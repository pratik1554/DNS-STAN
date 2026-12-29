import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { normalizeName } from './dns/name.ts';
import { DEFAULT_CACHE_ENTRIES, validateCacheEntries } from './resolver/cache.ts';
import type { Upstream } from './resolver/forwarder.ts';
import type { LogLevel } from './util/log.ts';

interface ZoneConfig {
  origin: string;
  file: string;
}

interface Config {
  listen: { address: string; port: number };
  ui: { address: string; port: number; enabled: boolean; allowedHosts: string[] };
  metrics: { address: string; port: number; enabled: boolean };
  zones: ZoneConfig[];
  upstreams: Upstream[];
  cacheEntries: number;
  recursionAllowedClients: string[];
  logLevel: LogLevel;
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(field + ' must be an object');
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(field + ' must be an array');
  return value;
}

function nonemptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(field + ' must be a nonempty string');
  }
  return value;
}

function ipAddress(value: unknown, field: string): string {
  const address = nonemptyString(value, field);
  if (!isIP(address)) throw new Error(field + ' must be an IPv4 or IPv6 address');
  return address;
}

function port(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(field + ' must be an integer from 1 to 65535');
  }
  return value;
}

export function parseConfig(value: unknown): Config {
  const root = object(value, 'configuration');
  const { listen = {}, ui = {}, metrics = {}, zones = [{ origin: 'example.test', file: 'zones/example.test.zone' }],
    upstreams = [], cacheEntries = DEFAULT_CACHE_ENTRIES, recursionAllowedClients = [], logLevel = 'info' } = root;
  const { address: dnsAddress = '127.0.0.1', port: dnsPort = 1053 } = object(listen, 'listen');
  const { address: uiAddress = '127.0.0.1', port: uiPort = 1054, enabled = true, allowedHosts = [] } = object(ui, 'ui');
  const { address: metricsAddress = '127.0.0.1', port: metricsPort = 9100, enabled: metricsEnabled = false } =
    object(metrics, 'metrics');
  if (typeof enabled !== 'boolean') throw new Error('ui.enabled must be a boolean');
  if (typeof metricsEnabled !== 'boolean') throw new Error('metrics.enabled must be a boolean');
  if (logLevel !== 'debug' && logLevel !== 'info' && logLevel !== 'warn' && logLevel !== 'error') {
    throw new Error('logLevel must be debug, info, warn, or error');
  }

  return {
    listen: { address: nonemptyString(dnsAddress, 'listen.address'), port: port(dnsPort, 'listen.port') },
    ui: {
      address: nonemptyString(uiAddress, 'ui.address'),
      port: port(uiPort, 'ui.port'),
      enabled,
      allowedHosts: array(allowedHosts, 'ui.allowedHosts').map((host, i) => nonemptyString(host, 'ui.allowedHosts[' + i + ']')),
    },
    metrics: {
      address: nonemptyString(metricsAddress, 'metrics.address'),
      port: port(metricsPort, 'metrics.port'),
      enabled: metricsEnabled,
    },
    cacheEntries: validateCacheEntries(cacheEntries),
    zones: array(zones, 'zones').map((entry, i) => {
      const field = 'zones[' + i + ']';
      const zone = object(entry, field);
      let origin: string;
      try {
        origin = normalizeName(nonemptyString(zone.origin, field + '.origin').trim());
      } catch (error) {
        throw new Error(field + '.origin is invalid', { cause: error });
      }
      if (!origin) throw new Error(field + '.origin must not be the DNS root');
      return { origin, file: nonemptyString(zone.file, field + '.file') };
    }),
    upstreams: array(upstreams, 'upstreams').map((entry, i) => {
      const field = 'upstreams[' + i + ']';
      const upstream = object(entry, field);
      return { address: ipAddress(upstream.address, field + '.address'), port: port(upstream.port === undefined ? 53 : upstream.port, field + '.port') };
    }),
    recursionAllowedClients: array(recursionAllowedClients, 'recursionAllowedClients').map((entry, i) =>
      ipAddress(entry, 'recursionAllowedClients[' + i + ']')),
    logLevel,
  };
}

export function loadConfig(path: string, allowMissing: boolean): Config {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return parseConfig({});
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON in ' + path);
  }
  return parseConfig(value);
}
