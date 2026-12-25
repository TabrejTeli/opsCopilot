import client from "prom-client";
import type { Request, Response, NextFunction } from "express";

export const register = new client.Registry();
client.collectDefaultMetrics({ register });

const httpRequestsTotal = new client.Counter({
    name: "http_requests_total",
    help: "Total HTTP requests handled by incident-api",
    labelNames: ["method", "route", "status_code"] as const,
    registers: [register],
});

const httpRequestDuration = new client.Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request latency in seconds",
    labelNames: ["method", "route", "status_code"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [register],
});

export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
    if (req.path === "/metrics") return next();

    const end = httpRequestDuration.startTimer();
    res.on("finish", () => {
        const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
        const labels = {
            method: req.method,
            route: String(route),
            status_code: String(res.statusCode),
        };
        httpRequestsTotal.inc(labels);
        end(labels);
    });
    next();
}

export async function metricsHandler(_req: Request, res: Response) {
    res.set("Content-Type", register.contentType);
    res.end(await register.metrics());
}
