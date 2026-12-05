// @effect-diagnostics nodeBuiltinImport:off - Encrypts fixtures with the same
// OSCrypt primitives the module under test decrypts.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { decryptChromiumValue, readChromiumCookieDatabase } from "./ChromiumCookies.ts";
import { cookieScope } from "./CookieDatabase.ts";

const encryptWindowsV10 = (value: string | Buffer, key: Buffer): Uint8Array => {
  const nonce = Buffer.from("0123456789ab");
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([Buffer.from("v10"), nonce, encrypted, cipher.getAuthTag()]);
};

const boundValue = (host: string, value: string) =>
  Buffer.concat([NodeCrypto.createHash("sha256").update(host).digest(), Buffer.from(value)]);

const gcmKey = Buffer.from("0123456789abcdef0123456789abcdef");

describe("cookieScope", () => {
  it("keeps a host-only cookie host-only", () => {
    expect(cookieScope("example.test", "/", true)).toEqual({
      url: "https://example.test/",
      domain: undefined,
    });
  });

  it("brackets bare IPv6 hosts without duplicating existing brackets", () => {
    expect(cookieScope("::1", "/", false)).toEqual({
      url: "http://[::1]/",
      domain: undefined,
    });
    expect(cookieScope("[::1]", "/app", true)).toEqual({
      url: "https://[::1]/app",
      domain: undefined,
    });
  });
});

describe("readChromiumCookieDatabase", () => {
  it("decrypts Windows v10 AES-GCM records and rejects app-bound v20 records", () => {
    const host = ".example.test";
    const bound = boundValue(host, "windows value");

    expect(
      decryptChromiumValue(encryptWindowsV10(bound, gcmKey), { gcmV10: gcmKey }, host, 24),
    ).toBe("windows value");
    expect(
      decryptChromiumValue(Buffer.from("v20app-bound"), { gcmV10: gcmKey }, host, 24),
    ).toBeNull();
    expect(
      decryptChromiumValue(
        encryptWindowsV10(bound, Buffer.alloc(32, 1)),
        { gcmV10: gcmKey },
        host,
        24,
      ),
    ).toBeNull();
  });

  it.effect("reads plaintext, encrypted, and genuinely empty cookie values", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3code-chromium-cookies-",
      });
      const filename = `${directory}/Cookies`;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table meta (key text primary key, value text not null)`;
        yield* sql`insert into meta values ('version', 23)`;
        yield* sql`
          create table cookies (
            host_key text not null,
            name text not null,
            value text not null,
            encrypted_value blob not null,
            path text not null,
            expires_utc integer not null,
            is_secure integer not null,
            is_httponly integer not null,
            samesite integer not null,
            top_frame_site_key text not null default ''
          )
        `;
        yield* sql`
          insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite) values
            ('plain.example', 'plain', 'stored plaintext', ${new Uint8Array()}, '/', 0, 0, 0, -1)
        `;
        yield* sql`
          insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite) values
            ('secure.example', 'encrypted', '', ${encryptWindowsV10("stored encrypted", gcmKey)}, '/', 0, 1, 1, 2)
        `;
        yield* sql`
          insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite) values
            ('empty.example', 'empty', '', ${new Uint8Array()}, '/', 0, 0, 0, 0)
        `;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

      const result = yield* readChromiumCookieDatabase(filename, { gcmV10: gcmKey });

      expect(result.undecryptable).toBe(0);
      expect(result.cookies.map(({ name, value }) => ({ name, value }))).toEqual([
        { name: "plain", value: "stored plaintext" },
        { name: "encrypted", value: "stored encrypted" },
        { name: "empty", value: "" },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("enforces domain binding only for schema 24 and newer", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3code-chromium-cookies-",
      });
      const filename = `${directory}/Cookies`;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table meta (key text primary key, value text not null)`;
        yield* sql`insert into meta values ('version', 24)`;
        yield* sql`
          create table cookies (
            host_key text not null, name text not null, value text not null,
            encrypted_value blob not null, path text not null, expires_utc integer not null,
            is_secure integer not null, is_httponly integer not null, samesite integer not null,
            top_frame_site_key text not null default ''
          )
        `;
        yield* sql`insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite) values
          ('bound.example', 'valid', '', ${encryptWindowsV10(boundValue("bound.example", "kept"), gcmKey)}, '/', 0, 1, 0, 0)`;
        yield* sql`insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite) values
          ('wrong.example', 'mismatch', '', ${encryptWindowsV10(boundValue("another.example", "drop"), gcmKey)}, '/', 0, 1, 0, 0)`;
        yield* sql`insert into cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite) values
          ('short.example', 'short', '', ${encryptWindowsV10("short value", gcmKey)}, '/', 0, 1, 0, 0)`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

      const result = yield* readChromiumCookieDatabase(filename, { gcmV10: gcmKey });

      expect(result.cookies.map(({ name, value }) => ({ name, value }))).toEqual([
        { name: "valid", value: "kept" },
      ]);
      expect(result.undecryptable).toBe(2);
      expect(result.undecryptableHosts).toEqual(["wrong.example", "short.example"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads a cookie database the browser has emptied as having no cookies", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3code-chromium-cookies-",
      });
      const filename = `${directory}/Cookies`;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table scratch (id integer)`;
        yield* sql`drop table scratch`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

      const result = yield* readChromiumCookieDatabase(filename, { gcmV10: gcmKey });

      expect(result).toEqual({ cookies: [], undecryptable: 0, undecryptableHosts: [] });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("skips partitioned cookies without breaking pre-CHIPS schemas", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3code-chromium-cookies-",
      });
      const legacyFilename = `${directory}/LegacyCookies`;
      const chipsFilename = `${directory}/ChipsCookies`;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table meta (key text primary key, value integer not null)`;
        yield* sql`insert into meta values ('version', 14)`;
        yield* sql`
          create table cookies (
            host_key text not null, name text not null, value text not null,
            encrypted_value blob not null, path text not null, expires_utc integer not null,
            is_secure integer not null, is_httponly integer not null, samesite integer not null
          )
        `;
        yield* sql`insert into cookies values
          ('legacy.example', 'legacy', 'kept', ${new Uint8Array()}, '/', 0, 0, 0, 0)`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: legacyFilename })));

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table meta (key text primary key, value integer not null)`;
        yield* sql`insert into meta values ('version', 23)`;
        yield* sql`
          create table cookies (
            host_key text not null, name text not null, value text not null,
            encrypted_value blob not null, path text not null, expires_utc integer not null,
            is_secure integer not null, is_httponly integer not null, samesite integer not null,
            top_frame_site_key text not null
          )
        `;
        yield* sql`insert into cookies values
          ('plain.example', 'plain', 'kept', ${new Uint8Array()}, '/', 0, 0, 0, 0, '')`;
        yield* sql`insert into cookies values
          ('partitioned.example', 'partitioned', 'must skip', ${new Uint8Array()}, '/', 0, 1, 0, 0, 'https://top.example')`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: chipsFilename })));

      const legacy = yield* readChromiumCookieDatabase(legacyFilename, { gcmV10: gcmKey });
      const chips = yield* readChromiumCookieDatabase(chipsFilename, { gcmV10: gcmKey });

      expect(legacy.cookies.map(({ name }) => name)).toEqual(["legacy"]);
      expect(legacy.undecryptable).toBe(0);
      expect(chips.cookies.map(({ name }) => name)).toEqual(["plain"]);
      expect(chips.undecryptable).toBe(1);
      expect(chips.undecryptableHosts).toEqual(["partitioned.example"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
