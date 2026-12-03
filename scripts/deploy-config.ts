import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSON5 from 'json5';

/** The configuration a production deploy reads; written beside `wrangler.jsonc` so its relative paths still hold. */
export const DEPLOY_CONFIG = resolve(import.meta.dirname, '../apps/worker/wrangler.deploy.json');

const SOURCE_CONFIG = resolve(import.meta.dirname, '../apps/worker/wrangler.jsonc');

const API = 'https://api.cloudflare.com/client/v4';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The values one deployment owns, which the repository does not carry. */
export type Deployment = {
  appUrl: string;
  accountId: string;
  controlDatabaseId: string;
};

type Migration = {
  tag: string;
  new_sqlite_classes?: string[];
  new_classes?: string[];
  [key: string]: unknown;
};

type Wrangler = {
  name?: string;
  vars?: Record<string, unknown>;
  d1_databases?: Array<{ binding: string; database_id?: string }>;
  durable_objects?: { bindings?: Array<{ name: string; class_name: string; [key: string]: unknown }>; [key: string]: unknown };
  containers?: Array<{ class_name: string; [key: string]: unknown }>;
  migrations?: Migration[];
  [key: string]: unknown;
};

type Binding = { type?: string; name?: string; text?: string; database_id?: string };

type Answer<T> = { success?: boolean; result?: T; errors?: Array<{ message?: string }> };

const present = (value: string | undefined): string | undefined => value?.trim() || undefined;

/** Checks one deployment's values, wherever they were read from. */
export const deployment = (values: { appUrl: string | undefined; accountId: string | undefined; controlDatabaseId: string | undefined }): Deployment => {
  const { appUrl, accountId, controlDatabaseId } = values;
  if (!appUrl) throw new Error('APP_URL is missing: set it on the Worker (runtime variable) or in the deploy environment.');
  if (!accountId) throw new Error('CLOUDFLARE_ACCOUNT_ID is missing: set it on the Worker (runtime variable) or in the deploy environment.');
  if (!controlDatabaseId) throw new Error('CONTROL_DATABASE_ID is missing: bind CONTROL_DB on the Worker or set it in the deploy environment.');
  const origin = URL.canParse(appUrl) ? new URL(appUrl) : null;
  if (!origin || origin.protocol !== 'https:' || origin.origin !== appUrl.replace(/\/$/u, '')) {
    throw new Error(`APP_URL must be an https origin with no path, such as https://orangeagent.example.workers.dev; got ${appUrl}.`);
  }
  if (!UUID.test(controlDatabaseId)) throw new Error(`CONTROL_DATABASE_ID must be the Control D1 database's UUID; got ${controlDatabaseId}.`);
  return { appUrl: origin.origin, accountId, controlDatabaseId };
};

/** Reads a deployment's values from the environment alone, as CI and a first deploy give them. */
export const deploymentFrom = (env: NodeJS.ProcessEnv): Deployment => deployment({
  appUrl: present(env.APP_URL),
  accountId: present(env.CLOUDFLARE_ACCOUNT_ID),
  controlDatabaseId: present(env.CONTROL_DATABASE_ID),
});

/** Asks the Cloudflare API one thing with the build's token, and answers its result. */
const ask = async <T>(input: { fetch: typeof fetch; token: string; path: string }): Promise<T> => {
  const response = await input.fetch(`${API}${input.path}`, { headers: { authorization: `Bearer ${input.token}` } });
  const body = await response.json() as Answer<T>;
  if (!response.ok || !body.success || body.result === undefined) {
    throw new Error(`Cloudflare API ${input.path} failed: ${response.status} ${body.errors?.map(({ message }) => message).join('; ') ?? ''}`);
  }
  return body.result;
};

/**
 * Reads the values the environment leaves out from the Worker already
 * deployed: its APP_URL variable and the database its CONTROL_DB names.
 * Workers Builds hands the build an API token but not the Worker's runtime
 * variables, so the live Worker is where a redeploy finds them.
 */
export const deploymentOf = async (input: {
  env: NodeJS.ProcessEnv;
  workerName: string;
  fetch: typeof fetch;
}): Promise<Deployment> => {
  const { env } = input;
  const appUrl = present(env.APP_URL);
  const controlDatabaseId = present(env.CONTROL_DATABASE_ID);
  let accountId = present(env.CLOUDFLARE_ACCOUNT_ID);
  if (appUrl && controlDatabaseId && accountId) return deployment({ appUrl, accountId, controlDatabaseId });

  const token = present(env.CLOUDFLARE_API_TOKEN);
  if (!token) return deployment({ appUrl, accountId, controlDatabaseId });
  const request = <T>(path: string): Promise<T> => ask<T>({ fetch: input.fetch, token, path });

  if (!accountId) {
    const accounts = await request<Array<{ id: string }>>('/accounts');
    if (accounts.length !== 1) throw new Error(`CLOUDFLARE_ACCOUNT_ID is missing and the API token reaches ${accounts.length} accounts.`);
    accountId = accounts[0]?.id;
  }
  const settings = await request<{ bindings?: Binding[] }>(
    `/accounts/${accountId}/workers/scripts/${encodeURIComponent(input.workerName)}/settings`,
  );
  const bindings = settings.bindings ?? [];
  return deployment({
    appUrl: appUrl ?? bindings.find(({ type, name }) => type === 'plain_text' && name === 'APP_URL')?.text,
    accountId,
    controlDatabaseId: controlDatabaseId ?? bindings.find(({ type, name }) => type === 'd1' && name === 'CONTROL_DB')?.database_id,
  });
};

/** The committed configuration with one deployment's origin, account and Control database filled in. */
export const deployConfig = (source: Wrangler, values: Deployment): Wrangler => {
  const databases = source.d1_databases ?? [];
  if (!databases.some(({ binding }) => binding === 'CONTROL_DB')) throw new Error('wrangler.jsonc binds no CONTROL_DB.');
  return {
    ...source,
    vars: {
      ...source.vars,
      APP_URL: values.appUrl,
      WEB_ORIGIN: values.appUrl,
      RP_ID: new URL(values.appUrl).hostname,
      CLOUDFLARE_ACCOUNT_ID: values.accountId,
    },
    d1_databases: databases.map((database) => (
      database.binding === 'CONTROL_DB' ? { ...database, database_id: values.controlDatabaseId } : database
    )),
  };
};

/**
 * The Durable Object migration the deployed Worker stands at, as Wrangler
 * itself reads it; undefined when the build holds no token or the Worker was
 * never deployed.
 */
export const appliedMigration = async (input: {
  env: NodeJS.ProcessEnv;
  workerName: string;
  accountId: string;
  fetch: typeof fetch;
}): Promise<string | undefined> => {
  const token = present(input.env.CLOUDFLARE_API_TOKEN);
  if (!token) return undefined;
  const scripts = await ask<Array<{ id?: string; migration_tag?: string }>>({ fetch: input.fetch, token, path: `/accounts/${input.accountId}/workers/scripts` });
  return present(scripts.find(({ id }) => id === input.workerName)?.migration_tag);
};

/**
 * The configuration a preview uploads. `wrangler versions upload` refuses a
 * version that creates a Durable Object class: only a deploy applies a
 * migration. So a preview leaves out the migrations the deployed Worker has
 * not reached yet, and the bindings and Containers of the classes they
 * create; the Worker then runs as it does where such a class is not bound.
 * A pending migration that renames, deletes or transfers a class is left as
 * it is, since no version without it would be the one under review.
 */
export const previewConfig = (config: Wrangler, applied: string | undefined): Wrangler => {
  const migrations = config.migrations ?? [];
  const reached = migrations.findIndex(({ tag }) => tag === applied);
  if (reached < 0) return config;
  const pending = migrations.slice(reached + 1);
  if (pending.length === 0) return config;
  if (pending.some(({ tag, new_sqlite_classes: _sqlite, new_classes: _classes, ...rest }) => tag === undefined || Object.keys(rest).length > 0)) return config;
  const created = new Set(pending.flatMap((migration) => [...migration.new_sqlite_classes ?? [], ...migration.new_classes ?? []]));
  return {
    ...config,
    migrations: migrations.slice(0, reached + 1),
    ...(config.durable_objects ? { durable_objects: { ...config.durable_objects, bindings: (config.durable_objects.bindings ?? []).filter(({ class_name }) => !created.has(class_name)) } } : {}),
    ...(config.containers ? { containers: config.containers.filter(({ class_name }) => !created.has(class_name)) } : {}),
  };
};

const main = async (): Promise<void> => {
  const source = JSON5.parse(readFileSync(SOURCE_CONFIG, 'utf8')) as Wrangler;
  const workerName = present(process.env.CLOUDFLARE_WORKER_NAME) ?? source.name;
  if (!workerName) throw new Error('wrangler.jsonc names no Worker.');
  const values = await deploymentOf({ env: process.env, workerName, fetch });
  const filled = deployConfig(source, values);
  const preview = process.argv.includes('--preview');
  const config = preview ? previewConfig(filled, await appliedMigration({ env: process.env, workerName, accountId: values.accountId, fetch })) : filled;
  writeFileSync(DEPLOY_CONFIG, `${JSON.stringify(config, null, 2)}\n`);
  const held = (filled.migrations ?? []).slice(config.migrations?.length ?? 0).map(({ tag }) => tag);
  process.stdout.write(`${JSON.stringify({ phase: 'deploy_config', appUrl: values.appUrl, ...(preview ? { preview: true, migrationsLeftToDeploy: held } : {}) })}\n`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

/** The configuration the deploy's later steps read: the one deploy:config wrote, else the committed one. */
export const deployedConfigPath = (): string => (existsSync(DEPLOY_CONFIG) ? DEPLOY_CONFIG : SOURCE_CONFIG);
