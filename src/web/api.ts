import { hc } from "hono/client";
import type { AppType } from "../worker/app.js";

export const api = hc<AppType>("/");

export type Fetcher = typeof api;
