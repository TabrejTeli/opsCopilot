import { pool } from '../config/db';
import { CreateIncidentInput } from '../schemas/incident.schema';

export class IncidentRepository {
    async createWithIdempotency(input: CreateIncidentInput, idempotencyKey?: string) {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            // 1. Check idempotency inside transaction
            if (idempotencyKey) {
                const existing = await client.query(
                    'SELECT response_code, response_body FROM idempotency_keys WHERE key = $1',
                    [idempotencyKey]
                );
                if (existing.rows.length > 0) {
                    await client.query('COMMIT');
                    return { cached: true, status: existing.rows[0].response_code, data: existing.rows[0].response_body };
                }
            }

            // 2. Insert incident using parameterized query ($1, $2...) to block SQL Injection
            const incidentCode = `INC-${Math.floor(1000 + Math.random() * 9000)}`;
            const insertRes = await client.query(
                `INSERT INTO incidents (incident_code, title, description, severity, service_name)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, incident_code AS "incidentCode", title, description, severity, service_name AS "serviceName", status, created_at AS "createdAt"`,
                [incidentCode, input.title, input.description, input.severity, input.serviceName]
            );

            const createdIncident = insertRes.rows[0];

            // 3. Persist idempotency record atomically
            if (idempotencyKey) {
                await client.query(
                    'INSERT INTO idempotency_keys (key, response_code, response_body) VALUES ($1, $2, $3)',
                    [idempotencyKey, 201, JSON.stringify(createdIncident)]
                );
            }

            await client.query('COMMIT');
            return { cached: false, status: 201, data: createdIncident };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release(); // Always return connection to pool!
        }
    }

    async findAll(limit = 20) {
        const res = await pool.query(
            `SELECT id, incident_code AS "incidentCode", title, severity, service_name AS "serviceName", status, created_at AS "createdAt"
       FROM incidents
       ORDER BY created_at DESC
       LIMIT $1`,
            [limit]
        );
        return res.rows;
    }
}
