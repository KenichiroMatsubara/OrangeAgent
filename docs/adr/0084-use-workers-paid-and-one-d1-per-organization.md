# Use Workers Paid and one D1 per Organization

> Superseded in part: no Queue is used, the tick claims due Jobs from D1 itself, and the Worker has Durable Objects of its own, a Run Token's (ADR 0199) and each Operator Chat conversation's (ADR 0201) among them, which keep their records in D1. `CONTEXT.md` states how Jobs and Durable Objects behave now.


Cloudflare Cron reads due schedules and Jobs from D1. Cloudflare Queue messages remain replaceable wake-up hints containing only an Organization identifier and Job identifier; the owning Organization D1 database is authoritative and scheduled recovery scans rediscover lost or expired hints.

The deployment targets the Workers Paid minimum of approximately $5 per month under its intended small-organization workload, but accepts that Workers, D1, Queues, R2, Containers, or other metered overage may increase the bill. Application-owned Durable Objects are not used.

Database count itself does not determine D1 charges, so database-per-Organization isolation is preferred over a shared tenant database.

Organization databases are provisioned on demand under ADR 0087; this decision does not define a fixed database pool or slot count.
