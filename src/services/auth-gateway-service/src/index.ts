import dotenv from 'dotenv';
import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import Redis from 'ioredis';
import pino from 'pino';
import { z } from 'zod';

dotenv.config();

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    base: { service: 'auth-gateway-service' },
    timestamp: pino.stdTimeFunctions.isoTime,
});

const AUTH_PORT = Number(process.env.AUTH_PORT || 3002);
const AUTH_DATABASE_URL = process.env.AUTH_DATABASE_URL;
const JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET;
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET;
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

if (!AUTH_DATABASE_URL || !JWT_ACCESS_SECRET || !JWT_REFRESH_SECRET) {
    throw new Error('FATAL: AUTH_DATABASE_URL, JWT_ACCESS_SECRET, and JWT_REFRESH_SECRET are required');
}

const pool = new Pool({ connectionString: AUTH_DATABASE_URL, max: 15 });
const redis = new Redis(REDIS_URL);

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

type Role = 'ADMIN' | 'ENGINEER';

interface AccessPayload {
    sub: string;
    email: string;
    role: Role;
}

interface RefreshPayload {
    sub: string;
    jti: string;
}

const registerSchema = z.object({
    email: z.string().email(),
    password: z.string().min(8).max(128),
    role: z.enum(['ADMIN', 'ENGINEER']).default('ENGINEER'),
});

const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
});

const hashPassword = (password: string): Promise<string> =>
    new Promise((resolve, reject) => {
        const salt = crypto.randomBytes(16).toString('hex');
        crypto.scrypt(password, salt, 64, (err, derived) => {
            if (err) return reject(err);
            resolve(`${salt}:${derived.toString('hex')}`);
        });
    });

const verifyPassword = (password: string, stored: string): Promise<boolean> =>
    new Promise((resolve, reject) => {
        const [salt, keyHex] = stored.split(':');
        if (!salt || !keyHex) return resolve(false);
        crypto.scrypt(password, salt, 64, (err, derived) => {
            if (err) return reject(err);
            const keyBuf = Buffer.from(keyHex, 'hex');
            if (keyBuf.length !== derived.length) return resolve(false);
            resolve(crypto.timingSafeEqual(keyBuf, derived));
        });
    });

const setRefreshCookie = (res: Response, token: string) => {
    res.cookie('refresh_token', token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: REFRESH_TTL_SECONDS * 1000,
        path: '/api/v1/auth',
    });
};

const issueSession = async (user: { id: string; email: string; role: Role }, res: Response) => {
    const jti = crypto.randomUUID();
    const accessToken = jwt.sign(
        { sub: user.id, email: user.email, role: user.role } satisfies AccessPayload,
        JWT_ACCESS_SECRET,
        { expiresIn: ACCESS_TTL_SECONDS }
    );
    const refreshToken = jwt.sign(
        { sub: user.id, jti } satisfies RefreshPayload,
        JWT_REFRESH_SECRET,
        { expiresIn: REFRESH_TTL_SECONDS }
    );

    // Namespaced keys so auth never collides with BullMQ's bull:* keys
    await redis
        .multi()
        .set(`refresh:${jti}`, user.id, 'EX', REFRESH_TTL_SECONDS)
        .sadd(`user_sessions:${user.id}`, jti)
        .expire(`user_sessions:${user.id}`, REFRESH_TTL_SECONDS)
        .exec();

    setRefreshCookie(res, refreshToken);
    return accessToken;
};

const revokeAllUserSessions = async (userId: string) => {
    const jtis = await redis.smembers(`user_sessions:${userId}`);
    if (jtis.length > 0) {
        await redis.del(...jtis.map((id) => `refresh:${id}`));
    }
    await redis.del(`user_sessions:${userId}`);
};

const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Missing Bearer access token' });
    }
    try {
        const token = authHeader.slice(7);
        const decoded = jwt.verify(token, JWT_ACCESS_SECRET) as AccessPayload;
        res.locals.user = decoded;
        return next();
    } catch {
        return res.status(401).json({ error: 'Invalid or expired access token' });
    }
};

const requireRole =
    (...allowed: Role[]) =>
        (_req: Request, res: Response, next: NextFunction) => {
            const user = res.locals.user as AccessPayload | undefined;
            if (!user || !allowed.includes(user.role)) {
                return res.status(403).json({ error: 'Forbidden: insufficient role' });
            }
            return next();
        };

const app = express();
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

app.use((req, res, next) => {
    const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
    req.headers['x-correlation-id'] = correlationId;
    res.setHeader('X-Correlation-ID', correlationId);
    next();
});

app.get('/health', async (_req, res) => {
    try {
        await pool.query('SELECT 1');
        await redis.ping();
        res.status(200).json({ status: 'UP', database: 'CONNECTED', redis: 'CONNECTED' });
    } catch (err) {
        logger.error({ err }, 'Auth health check failed');
        res.status(503).json({ status: 'DOWN' });
    }
});

app.post('/api/v1/auth/register', async (req, res, next) => {
    try {
        const input = registerSchema.parse(req.body);
        const passwordHash = await hashPassword(input.password);
        const result = await pool.query(
            `INSERT INTO users (email, password_hash, role)
       VALUES ($1, $2, $3)
       RETURNING id, email, role`,
            [input.email.toLowerCase(), passwordHash, input.role]
        );
        const user = result.rows[0] as { id: string; email: string; role: Role };
        const accessToken = await issueSession(user, res);
        logger.info({ userId: user.id, role: user.role, correlationId: req.headers['x-correlation-id'] }, 'User registered');
        return res.status(201).json({ user, accessToken });
    } catch (err: any) {
        if (err?.code === '23505') {
            return res.status(409).json({ error: 'Email already registered' });
        }
        if (err instanceof z.ZodError) {
            return res.status(400).json({ errors: err.errors });
        }
        return next(err);
    }
});

app.post('/api/v1/auth/login', async (req, res, next) => {
    try {
        const input = loginSchema.parse(req.body);
        const result = await pool.query(
            'SELECT id, email, password_hash, role FROM users WHERE email = $1',
            [input.email.toLowerCase()]
        );
        const row = result.rows[0];
        if (!row || !(await verifyPassword(input.password, row.password_hash))) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }
        const user = { id: row.id as string, email: row.email as string, role: row.role as Role };
        const accessToken = await issueSession(user, res);
        logger.info({ userId: user.id, correlationId: req.headers['x-correlation-id'] }, 'User logged in');
        return res.status(200).json({ user, accessToken });
    } catch (err) {
        if (err instanceof z.ZodError) {
            return res.status(400).json({ errors: err.errors });
        }
        return next(err);
    }
});

app.post('/api/v1/auth/refresh', async (req, res) => {
    const token = req.cookies?.refresh_token as string | undefined;
    if (!token) {
        return res.status(401).json({ error: 'Missing refresh_token cookie' });
    }
    try {
        const decoded = jwt.verify(token, JWT_REFRESH_SECRET) as RefreshPayload;
        const storedUserId = await redis.get(`refresh:${decoded.jti}`);

        if (!storedUserId || storedUserId !== decoded.sub) {
            await revokeAllUserSessions(decoded.sub);
            logger.warn({ userId: decoded.sub, jti: decoded.jti }, 'Refresh token reuse detected; all sessions revoked');
            return res.status(401).json({ error: 'Session revoked due to token reuse' });
        }

        // Consume old jti so it can never be replayed
        await redis.multi().del(`refresh:${decoded.jti}`).srem(`user_sessions:${decoded.sub}`, decoded.jti).exec();

        const result = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [decoded.sub]);
        const user = result.rows[0] as { id: string; email: string; role: Role } | undefined;
        if (!user) {
            return res.status(401).json({ error: 'User not found' });
        }

        const accessToken = await issueSession(user, res);
        return res.status(200).json({ user, accessToken });
    } catch {
        return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }
});

app.get('/api/v1/auth/admin-check', requireAuth, requireRole('ADMIN'), (_req, res) => {
    res.status(200).json({ ok: true, user: res.locals.user });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, 'Unhandled auth error');
    res.status(500).json({ error: 'Internal Server Error' });
});

const server = app.listen(AUTH_PORT, () => {
    logger.info(`auth-gateway-service listening on port ${AUTH_PORT}`);
});

const shutdown = (signal: string) => {
    logger.info(`${signal} received. Shutting down auth-gateway-service...`);
    server.close(async () => {
        await redis.quit();
        await pool.end();
        process.exit(0);
    });
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
