import dotenv from 'dotenv';
import { Worker, Job } from 'bullmq';
import pino from 'pino';

dotenv.config();

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    base: { service: 'notification-worker-service' },
    timestamp: pino.stdTimeFunctions.isoTime,
});

const redisUrl = new URL(process.env.REDIS_URL || 'redis://localhost:6379');

const connection = {
    host: redisUrl.hostname,
    port: Number(redisUrl.port || 6379),
    maxRetriesPerRequest: null,
};

const worker = new Worker(
    'incident-events',
    async (job: Job) => {
        const { incidentCode, title, severity, serviceName, correlationId } = job.data;

        logger.info(
            { jobId: job.id, attempt: job.attemptsMade + 1, incidentCode, severity, correlationId },
            'Processing incident alert job'
        );

        if (job.data.simulateFailure) {
            throw new Error('Simulated downstream Slack/PagerDuty timeout');
        }

        logger.info(
            { incidentCode, serviceName, title, correlationId },
            'On-call alert dispatched'
        );

        return { notified: true, incidentCode };
    },
    {
        connection,
        concurrency: 5,
    }
);

worker.on('failed', (job, err) => {
    logger.error(
        {
            jobId: job?.id,
            attemptsMade: job?.attemptsMade,
            correlationId: job?.data?.correlationId,
            err: err.message,
        },
        'Job attempt failed'
    );
});

const shutdown = async (signal: string) => {
    logger.info(`${signal} received. Waiting for active jobs to finish...`);
    await worker.close();
    process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

logger.info('notification-worker-service listening on queue: incident-events');
