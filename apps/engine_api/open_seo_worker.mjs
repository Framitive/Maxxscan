import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { BlockList, isIP } from 'node:net';
import { resolve } from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

const policy = JSON.parse(readFileSync(new URL('./address-policy.json', import.meta.url), 'utf8'));
function addSubnets(blockList, subnets, family) {
  for (const subnet of subnets) {
    const [address, bits] = subnet.split('/');
    blockList.addSubnet(address, Number(bits), family);
  }
}
const denied = new BlockList();
addSubnets(denied, policy.ipv4Denied, 'ipv4');
addSubnets(denied, policy.ipv6Denied, 'ipv6');
const publicV6 = new BlockList();
addSubnets(publicV6, policy.ipv6Public, 'ipv6');

function validAddress(ip) {
  if (ip.includes('%')) return false;
  if (isIP(ip) === 4) return !denied.check(ip, 'ipv4');
  return isIP(ip) === 6 && publicV6.check(ip, 'ipv6') && !denied.check(ip, 'ipv6');
}

class AddressDenied extends Error {}
function requireSafeEndpoint(hostname, port) {
  const host = hostname?.replace(/^\[|\]$/g, '');
  if (!host || ![80, 443].includes(Number(port)) ||
      (isIP(host) ? !validAddress(host) : !host.includes('.') || /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(host))) {
    throw new AddressDenied('Connection denied by public address policy.');
  }
  return host;
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, {all: true}, (error, results) => {
    if (error) return callback(error);
    if (!results.length || results.some(({address}) => !validAddress(address)))
      return callback(new AddressDenied('DNS did not return exclusively public addresses.'));
    if (options.all) return callback(null, results);
    const selected = options.family ? results.find(({family}) => family === options.family) : results[0];
    if (!selected) return callback(new Error('No reachable address family.'));
    callback(null, selected.address, selected.family);
  });
}

const runtimeRequire = createRequire(resolve('package.json'));
const cheerioRequire = createRequire(runtimeRequire.resolve('cheerio'));
const {Agent, buildConnector, setGlobalDispatcher} = cheerioRequire('undici');
const connector = buildConnector({lookup: guardedLookup});
const dispatcher = new Agent({connect(options, callback) {
  try {
    if (options.protocol !== 'https:' && options.protocol !== 'http:') throw new AddressDenied('Unsafe scheme.');
    const expectedPort = options.protocol === 'https:' ? 443 : 80;
    if (options.port && Number(options.port) !== expectedPort) throw new AddressDenied('Unsafe port.');
    requireSafeEndpoint(options.hostname, expectedPort);
  } catch (error) {
    callback(error);
    return;
  }
  return connector(options, callback);
}});
setGlobalDispatcher(dispatcher);

const maxBody = 5 * 1024 * 1024;
let requestBudget = 128;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async function boundedFetch(input, init={}) {
  const target = new URL(input instanceof Request ? input.url : input);
  const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (!["http:","https:"].includes(target.protocol) || target.username || target.password ||
      !["GET","HEAD"].includes(method) || requestBudget-- <= 0) {
    throw new AddressDenied("Audit request was rejected by the network policy.");
  }
  const queryKeys = [...target.searchParams.keys()];
  if (queryKeys.length > 64 || queryKeys.some(key => policy.sensitiveQueryKeys.includes(key.toLowerCase())))
    throw new AddressDenied("Authenticated fetch URLs are not allowed.");
  const expectedPort = target.protocol === "https:" ? 443 : 80;
  if (target.port && Number(target.port) !== expectedPort) throw new AddressDenied("Unsafe port.");
  requireSafeEndpoint(target.hostname,expectedPort);
  const limit = AbortSignal.timeout(10000);
  const signal = init.signal ? AbortSignal.any([limit,init.signal]) : limit;
  const response = await nativeFetch(input,{...init,signal,redirect:"manual"});
  if(!response.body) return response;
  let size=0;
  const checked = response.body.pipeThrough(new TransformStream({
    transform(chunk,controller){
      size+=chunk.byteLength;
      if(size>maxBody) throw Error("Decoded audit response exceeded its budget.");
      controller.enqueue(chunk);
    }
  }));
  const result = new Response(checked,{status:response.status,statusText:response.statusText,headers:response.headers});
  Object.defineProperty(result,"url",{value:response.url});
  return result;
};

const nativeTlsConnect = tls.connect;
tls.connect = function connect(options, ...rest) {
  requireSafeEndpoint(options.host, options.port);
  return nativeTlsConnect.call(this, {...options, rejectUnauthorized: true, lookup: guardedLookup}, ...rest);
};
syncBuiltinESMExports();

const version = runtimeRequire('./package.json').version;
const {runAudit} = await import(pathToFileURL(resolve('src/server/audit/index.ts')).href);
try {
  if (process.argv.includes('--health')) {
    console.log(JSON.stringify({version}));
  } else {
    const {url} = JSON.parse(readFileSync(0, 'utf8'));
    const target = new URL(url);
    const port = target.protocol === 'https:' ? 443 : 80;
    const host = requireSafeEndpoint(target.hostname, port);
    await new Promise((fulfill, reject) => guardedLookup(host, {all: true}, (error, rows) => {
      if (error) reject(error);
      else fulfill(rows);
    }));
    const raw = await runAudit(url, {source: 'api', brokenLinkLimit: 20, pagespeed: {enabled: false}});
    console.log(JSON.stringify({raw}));
  }
} catch (error) {
  const errorCode = error instanceof AddressDenied ? 'unsafe_target' : 'audit_failed';
  console.log(JSON.stringify({errorCode}));
} finally {
  await dispatcher.destroy();
}
