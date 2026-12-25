import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { correlationIdMiddleware } from './middlewares/correlationId';
import { errorHandler } from './middlewares/errorHandler';
import { createIncidentSchema } from './schemas/incident.schema';
import { IncidentRepository } from './repositories/incident.repository';
import { pool, closeDbPool } from './config/db';
import { incidentQueue, closeIncidentQueue } from './config/queue';
import { metricsMiddleware, metricsHandler } from "./metrics";
import { logger } from './utils/logger';

const app = express();
const PORT = process.env.PORT || 3001;
const incidentRepo = new IncidentRepository();

app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '10kb' }));
app.use(correlationIdMiddleware);

app.use(metricsMiddleware);
app.get("/metrics", metricsHandler);

app.use((_req, res, next) => {
    res.setHeader('X-Served-By', String(PORT));
    next();
});


app.get('/health', async (_req, res) => {
    try {
        await pool.query('SELECT 1');
        res.status(200).json({ status: 'UP', database: 'CONNECTED', uptime: process.uptime() });
    } catch (err) {
        logger.error({ err }, 'Health check failed');
        res.status(503).json({ status: 'DOWN', database: 'DISCONNECTED' });
    }
});

app.post('/api/v1/incidents', async (req, res, next) => {
    try {
        const parsed = createIncidentSchema.parse({ body: req.body, headers: req.headers });
        const idempotencyKey = parsed.headers['idempotency-key'];
        const correlationId = String(req.headers['x-correlation-id'] || '');

        const result = await incidentRepo.createWithIdempotency(parsed.body, idempotencyKey);

        if (!result.cached && (result.data.severity === 'SEV1' || result.data.severity === 'SEV2')) {
            await incidentQueue.add(
                'incident.created',
                {
                    incidentCode: result.data.incidentCode,
                    title: result.data.title,
                    severity: result.data.severity,
                    serviceName: result.data.serviceName,
                    correlationId,
                },
                { jobId: `alert-${result.data.incidentCode}` }
            );
        }

        logger.info(
            { incidentCode: result.data.incidentCode, cached: result.cached, correlationId },
            result.cached ? 'Returned idempotent response from Postgres' : 'Incident persisted to Postgres'
        );

        return res.status(result.status).json(result.data);
    } catch (error) {
        next(error);
    }
});

app.get('/api/v1/incidents', async (_req, res, next) => {
    try {
        const data = await incidentRepo.findAll();
        res.status(200).json({ data, count: data.length });
    } catch (error) {
        next(error);
    }
});

app.use(errorHandler);

const server = app.listen(PORT, () => {
    logger.info(`incident-crud-service listening on port ${PORT}`);
});

const shutdown = (signal: string) => {
    logger.info(`${signal} received. Starting graceful shutdown...`);
    server.close(async () => {
        await closeIncidentQueue();
        await closeDbPool();
        logger.info('HTTP server, BullMQ queue, and DB pool closed. Exiting process.');
        process.exit(0);
    });
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

