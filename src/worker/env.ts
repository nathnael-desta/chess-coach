import { z } from "zod";

export const EnvSchema = z.object({
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
  PUBLIC_APP_URL: z.string().url().default("http://127.0.0.1:8787"),
  BETTER_AUTH_SECRET: z.string().min(16).optional(),
  LICHESS_CLIENT_ID: z.string().min(1).optional(),
  LICHESS_CLIENT_SECRET: z.string().optional(),
  AI_GATEWAY_BASE_URL: z.string().url().optional(),
  WORKERS_AI_MODEL: z.string().min(1).default("@cf/google/gemma-4-26b-a4b-it"),
  DEV_AUTH_BYPASS: z.enum(["true", "false"]).default("false"),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface SqlResult<T = Record<string, unknown>> {
  results: T[];
}

export interface SqlStore {
  exec(sql: string): Promise<void>;
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<SqlResult<T>>;
  first<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T | null>;
  run(sql: string, params?: readonly unknown[]): Promise<void>;
}

export interface WorkerBindings {
  DB?: {
    exec(sql: string): Promise<unknown>;
    prepare(sql: string): {
      bind(...params: unknown[]): {
        all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
        first<T = Record<string, unknown>>(): Promise<T | null>;
        run(): Promise<unknown>;
      };
    };
  };
  AI?: WorkersAiBinding;
  SESSION_KV?: KvLike;
  APP_ENV?: string;
  PUBLIC_APP_URL?: string;
  BETTER_AUTH_SECRET?: string;
  LICHESS_CLIENT_ID?: string;
  LICHESS_CLIENT_SECRET?: string;
  AI_GATEWAY_BASE_URL?: string;
  WORKERS_AI_MODEL?: string;
  DEV_AUTH_BYPASS?: string;
}

export function parseEnv(raw: Record<string, unknown>): AppConfig {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== "") cleaned[k] = v;
  }
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new Error(
      `Invalid environment configuration (check Infisical sync / .env.example): ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  }
  if (parsed.data.APP_ENV === "production") {
    if (!parsed.data.BETTER_AUTH_SECRET) {
      throw new Error("Missing BETTER_AUTH_SECRET in production (sync via Infisical).");
    }
    if (!parsed.data.LICHESS_CLIENT_ID) {
      throw new Error("Missing LICHESS_CLIENT_ID in production (sync via Infisical).");
    }
    if (parsed.data.DEV_AUTH_BYPASS === "true") {
      throw new Error("DEV_AUTH_BYPASS=true is forbidden in production.");
    }
  }
  return parsed.data;
}
