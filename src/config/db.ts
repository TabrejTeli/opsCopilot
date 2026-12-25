import dotenv from 'dotenv';
dotenv.config();

import { Pool } from 'pg';
import { logger } from '../utils/logger';

if (!process.env.DATABASE_URL) {
    throw new Error('FATAL: DATABASE_URL environment variable is missing');
}

export const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 20, // Maximum connections in pool
    idleTimeoutMillis: 30000, // Close idle connections after 30s
    connectionTimeoutMillis: 2000, // Fail fast if DB is unreachable
});

pool.on('error', (err) => {
    logger.error({ err }, 'Unexpected error on idle PostgreSQL client');
});

export const closeDbPool = async () => {
    await pool.end();
    logger.info('PostgreSQL connection pool closed');
};
