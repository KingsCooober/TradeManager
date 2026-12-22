/**
 * 轻量 gzip 压缩中间件（零依赖，不引 compression 包）。
 *
 * 为什么自己写：服务器上没有跑 `npm install`（deploy 只做 git reset + pm2 restart），
 * 新增依赖会直接 require 失败。zlib 是 Node 内置的。
 *
 * 实测收益：tutorial/content.html 1326KB → 254KB，main.css 81KB → 16KB，
 * quant-strategies-data.js 516KB → 93KB。
 *
 * 实现方式：包住 res.writeHead —— 在响应头真正发出之前决定是否压缩并改写
 * Content-Encoding / 去掉 Content-Length（因为 express/static 常常显式
 * writeHead 或先 setHeader 再 end，等 end 时再改头已经晚了：headersSent 为 true）。
 * 然后缓冲 res.write / res.end 的正文，结束时 zlib.gzip 一次写出。
 *
 * 行为：
 *  - 只压文本类响应（text/* / JSON / JS / SVG）；图片、PDF、woff2 本来就压缩过，跳过；
 *  - 已知 Content-Length 且小于 1KB 不压（gzip 头开销不划算）；
 *  - 204 / 304 / 已带 Content-Encoding / HEAD 请求直接放行；
 *  - 缓冲完整响应再压缩（本项目文本响应最大 1.3MB，可接受）。
 */
'use strict';

const zlib = require('zlib');

const MIN_BYTES = 1024;
const TEXT_TYPE_RE = /^(text\/|application\/(json|javascript|xml|x-javascript)|image\/svg\+xml)/i;

function appendVary(existing) {
  const cur = String(existing || '');
  if (!cur) return 'Accept-Encoding';
  if (/(^|,)\s*accept-encoding\s*(,|$)/i.test(cur)) return cur;
  return cur + ', Accept-Encoding';
}

function headerFrom(headers, name) {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return headers[k];
  }
  return undefined;
}

function gzipMiddleware(req, res, next) {
  const accept = String(req.headers['accept-encoding'] || '');
  if (accept.indexOf('gzip') === -1 || req.method === 'HEAD') return next();

  const origWriteHead = res.writeHead.bind(res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks = [];
  let total = 0;
  let decided = false;
  let useGzip = false;

  function shouldGzip(statusCode, headers) {
    if (statusCode === 204 || statusCode === 304) return false;
    if (res.getHeader('Content-Encoding')) return false;
    let ct = res.getHeader('Content-Type') || headerFrom(headers, 'Content-Type');
    if (!ct || !TEXT_TYPE_RE.test(String(ct))) return false;
    let cl = res.getHeader('Content-Length');
    if (cl === undefined) cl = headerFrom(headers, 'Content-Length');
    if (cl !== undefined && Number(cl) < MIN_BYTES) return false;
    return true;
  }

  res.writeHead = function (statusCode, statusMessage, headers) {
    let hdrs = headers;
    let msg = statusMessage;
    if (typeof statusMessage === 'object' && statusMessage !== null) {
      hdrs = statusMessage;
      msg = undefined;
    }
    decided = true;
    useGzip = shouldGzip(statusCode, hdrs);
    if (useGzip) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', appendVary(res.getHeader('Vary')));
      res.removeHeader('Content-Length');
      if (hdrs) {
        const copy = {};
        for (const k of Object.keys(hdrs)) {
          if (k.toLowerCase() !== 'content-length') copy[k] = hdrs[k];
        }
        hdrs = copy;
      }
    }
    if (msg === undefined) return origWriteHead(statusCode, hdrs);
    return origWriteHead(statusCode, msg, hdrs);
  };

  function toBuffer(chunk, encoding) {
    if (chunk === undefined || chunk === null) return null;
    if (Buffer.isBuffer(chunk)) return chunk;
    if (chunk instanceof Uint8Array) return Buffer.from(chunk);
    return Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
  }

  res.write = function (chunk, encoding, cb) {
    if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    if (!decided) res.writeHead(res.statusCode);
    if (!useGzip) return origWrite(chunk, encoding, cb);
    const buf = toBuffer(chunk, encoding);
    if (buf) { chunks.push(buf); total += buf.length; }
    if (typeof cb === 'function') process.nextTick(cb);
    return true;
  };

  res.end = function (chunk, encoding, cb) {
    if (typeof chunk === 'function') { cb = chunk; chunk = undefined; encoding = undefined; }
    else if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    if (!decided) res.writeHead(res.statusCode);
    if (!useGzip) return origEnd(chunk, encoding, cb);

    const last = toBuffer(chunk, encoding);
    if (last) { chunks.push(last); total += last.length; }
    const body = Buffer.concat(chunks);
    if (total < MIN_BYTES) {
      // 小正文：虽已在 writeHead 写了 Content-Encoding: gzip，这里补一个合法的空 gzip 流，
      // 保证与响应头声明一致（否则浏览器会按 gzip 解压报错）。
      zlib.gzip(body, (err, gz) => {
        if (err) return origEnd(body, cb);
        return origEnd(gz, cb);
      });
      return res;
    }
    zlib.gzip(body, (err, gz) => {
      if (err) return origEnd(body, cb);
      origEnd(gz, cb);
    });
    return res;
  };

  next();
}

module.exports = { gzipMiddleware, MIN_BYTES, TEXT_TYPE_RE };
