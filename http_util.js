// http_util.js - Leak-safe HTTP/HTTPS Client Utility for InkFlow Server
const http = require('http');
const https = require('https');
const { URL } = require('url');

/**
 * Perform a leak-safe HTTP/HTTPS request returning JSON
 */
const fetchJson = (urlStr, options = {}) => {
  const timeoutMs = options.timeout || 10000;
  return new Promise((resolve, reject) => {
    try {
      const urlObj = new URL(urlStr);
      const client = urlObj.protocol === 'https:' ? https : http;
      const reqOptions = {
        method: options.method || 'GET',
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        headers: {
          'User-Agent': 'TrmnlPiServer/1.0 (RaspberryPi E-Ink Dashboard)',
          'Connection': 'close',
          ...(options.headers || {})
        },
        rejectUnauthorized: false
      };

      let timer = setTimeout(() => {
        req.destroy(new Error(`HTTP request timeout after ${timeoutMs}ms: ${urlStr}`));
      }, timeoutMs);

      const req = client.request(reqOptions, (res) => {
        let data = '';
        res.on('data', (chunk) => data += chunk);
        res.on('end', () => {
          clearTimeout(timer);
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`HTTP ${res.statusCode} from ${urlStr}`));
          }
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(new Error(`JSON parse error from ${urlStr}: ${err.message}`));
          }
        });
      });

      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * Perform a leak-safe HTTP/HTTPS request returning text/headers
 */
const fetchText = (urlStr, options = {}) => {
  const timeoutMs = options.timeout || 10000;
  return new Promise((resolve, reject) => {
    try {
      const urlObj = new URL(urlStr);
      const client = urlObj.protocol === 'https:' ? https : http;
      const reqOptions = {
        method: options.method || 'GET',
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        headers: {
          'User-Agent': 'TrmnlPiServer/1.0 (RaspberryPi E-Ink Dashboard)',
          'Connection': 'close',
          ...(options.headers || {})
        },
        rejectUnauthorized: false
      };

      let timer = setTimeout(() => {
        req.destroy(new Error(`HTTP request timeout after ${timeoutMs}ms: ${urlStr}`));
      }, timeoutMs);

      const req = client.request(reqOptions, (res) => {
        let data = '';
        res.on('data', (chunk) => data += chunk);
        res.on('end', () => {
          clearTimeout(timer);
          resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
        });
      });

      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    } catch (err) {
      reject(err);
    }
  });
};

/**
 * Perform a leak-safe HTTP/HTTPS request returning binary Buffer
 */
const fetchBuffer = (urlStr, options = {}) => {
  const timeoutMs = options.timeout || 10000;
  return new Promise((resolve, reject) => {
    try {
      const urlObj = new URL(urlStr);
      const client = urlObj.protocol === 'https:' ? https : http;
      const reqOptions = {
        method: options.method || 'GET',
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        headers: {
          'User-Agent': 'TrmnlPiServer/1.0 (RaspberryPi E-Ink Dashboard)',
          'Connection': 'close',
          ...(options.headers || {})
        },
        rejectUnauthorized: false
      };

      let timer = setTimeout(() => {
        req.destroy(new Error(`HTTP request timeout after ${timeoutMs}ms: ${urlStr}`));
      }, timeoutMs);

      const req = client.request(reqOptions, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        });
      });

      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    } catch (err) {
      reject(err);
    }
  });
};

module.exports = {
  fetchJson,
  fetchText,
  fetchBuffer
};
