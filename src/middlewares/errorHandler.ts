import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { logger } from '../utils/logger';

export class AppError extends Error {
    constructor(public statusCode: number, public message: string, public isOperational = true) {
        super(message);
    }
}

export const errorHandler = (err: Error, req: Request, res: Response, _next: NextFunction) => {
    const correlationId = req.headers['x-correlation-id'];

    if (err instanceof ZodError) {
        return res.status(400).json({
            status: 'fail',
            correlationId,
            errors: err.errors.map((e) => ({ path: e.path.join('.'), message: e.message })),
        });
    }

    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            status: 'error',
            correlationId,
            message: err.message,
        });
    }

    logger.error({ err, correlationId }, 'Unhandled system exception');
    return res.status(500).json({
        status: 'error',
        correlationId,
        message: 'Internal Server Error',
    });
};
