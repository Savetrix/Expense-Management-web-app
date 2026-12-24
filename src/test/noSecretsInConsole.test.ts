// L-25: nothing the web app logs may carry a password, an access token or a
// refresh token. The real thunks and api.ts interceptors run against a fake
// axios adapter while every console method is recorded.
//
// Run with: npm test
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { inspect } from "node:util";
import { configureStore } from "@reduxjs/toolkit";
import { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from "axios";

import api from "../lib/api";
import authReducer from "../store/auth/authSlice";
import { loginUser } from "../store/auth/authApi";
import invoiceReducer from "../store/invoice/invoiceSlice";
import { getInvoices } from "../store/invoice/invoiceApi";

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tokenExpiringIn = (ms: number, tag = "t", serverNow = Date.now()) =>
  `${b64url({ alg: "HS256" })}.${b64url({ id: tag, iat: Math.floor(serverNow / 1000), exp: Math.floor((serverNow + ms) / 1000) })}.sig`;

const storage = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
};

let respond: (config: InternalAxiosRequestConfig) => { status: number; data: unknown };
const adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
  const { status, data } = respond(config);
  const response = { data, status, statusText: "", headers: {}, config } as AxiosResponse;
  if (status >= 400) throw new AxiosError(`HTTP ${status}`, "ERR_BAD_REQUEST", config, null, response);
  return response;
};

const METHODS = ["log", "info", "warn", "error", "debug"] as const;
const originalConsole = Object.fromEntries(METHODS.map((m) => [m, console[m]]));
const originalAdapter = api.defaults.adapter;
let lines: string[] = [];

beforeEach(() => {
  lines = [];
  storage.clear();
  api.defaults.adapter = adapter;
  for (const m of METHODS) console[m] = (...args: unknown[]) => void lines.push(inspect(args, { depth: 8 }));
});

afterEach(() => {
  Object.assign(console, originalConsole);
  api.defaults.adapter = originalAdapter;
  storage.clear();
});

const makeStore = () => configureStore({ reducer: { auth: authReducer, invoice: invoiceReducer } });
const assertNotLogged = (...secrets: string[]) => {
  for (const secret of secrets) {
    assert.equal(lines.find((l) => l.includes(secret)), undefined, `console output contains ${secret}`);
  }
};

describe("no secrets in the browser console", () => {
  it("login success logs no password and no tokens", async () => {
    respond = (c) => {
      assert.equal(c.url, "/auth/login");
      return { status: 200, data: { data: { user: { _id: "u1" }, accessToken: "AT-SECRET-1", refreshToken: "RT-SECRET-1" } } };
    };
    const result = await makeStore().dispatch(loginUser({ email: "a@b.co", password: "PW-SECRET-1" }));
    assert.equal(result.meta.requestStatus, "fulfilled");
    assertNotLogged("PW-SECRET-1", "AT-SECRET-1", "RT-SECRET-1");
  });

  it("login failure logs no password", async () => {
    respond = () => ({ status: 401, data: { message: "Incorrect email or password" } });
    const result = await makeStore().dispatch(loginUser({ email: "a@b.co", password: "PW-SECRET-1" }));
    assert.equal(result.meta.requestStatus, "rejected");
    assertNotLogged("PW-SECRET-1");
  });

  it("a failed invoice fetch logs no access token", async () => {
    // Fresh token, so no refresh is attempted; assert on the whole JWT (the tag is base64url-encoded inside it).
    const token = tokenExpiringIn(15 * 60_000, "AT-SECRET-2");
    storage.set("accessToken", token);
    respond = (c) => {
      assert.match(c.url ?? "", /^\/invoices/);
      return { status: 500, data: { message: "boom" } };
    };
    const result = await makeStore().dispatch(getInvoices());
    assert.equal(result.meta.requestStatus, "rejected");
    assertNotLogged(token);
  });
});
