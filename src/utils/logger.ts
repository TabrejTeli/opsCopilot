import pino from 'pino';

export const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    base: { service: 'incident-crud-service' },
    timestamp: pino.stdTimeFunctions.isoTime,
});
