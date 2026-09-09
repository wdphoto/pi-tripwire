import assert from "node:assert/strict";
import test from "node:test";
import { isLocalHost, normalizeHost, parseAddressPort } from "./address.ts";

test("loopback/wildcard classification handles IPv4, expanded, mapped and scoped IPv6", () => {
  for (const host of ["*", "localhost", "0.0.0.0", "127.0.0.1", "127.1.2.3", "::", "[::1]", "0:0:0:0:0:0:0:1", "::1%lo0", "::ffff:127.2.3.4", "::ffff:7f02:304"]) {
    assert.equal(isLocalHost(host), true, host);
  }
  for (const host of ["", "192.168.1.20", "127.not-an-ip", "::ffff:192.168.1.2", "fe80::1%en0", "example.com"]) {
    assert.equal(isLocalHost(host), false, host);
  }
  assert.equal(normalizeHost("[0:0:0:0:0:0:0:1]"), "::1");
});

test("address parser requires a valid host and complete numeric port", () => {
  assert.deepEqual(parseAddressPort("[::1%lo0]:8000"), { host: "::1", port: 8000 });
  assert.deepEqual(parseAddressPort("*:1313"), { host: "*", port: 1313 });
  for (const address of ["127.0.0.1:80junk", "127.0.0.1:0", "127.0.0.1:65536", ":80", "junk:80", "[broken]:80"]) {
    assert.equal(parseAddressPort(address), undefined, address);
  }
});
