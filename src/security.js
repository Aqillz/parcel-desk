const tokenPattern = /^[a-f0-9]{64}$/;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function token() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte =>
    byte.toString(16).padStart(2, '0')).join('');
}

export async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function isToken(value) {
  return typeof value === 'string' && tokenPattern.test(value);
}

export function equalDigests(left, right) {
  let difference = 0;
  for (let index = 0; index < 64; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function cookieOptions(request) {
  return new URL(request.url).protocol === 'https:'
    ? { name: '__Host-parcel_desk', secure: '; Secure' }
    : { name: 'parcel_desk_local', secure: '' };
}

export function readSessionToken(request) {
  const { name } = cookieOptions(request);
  const cookies = request.headers.get('Cookie') ?? '';
  const value = cookies.split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(`${name}=`))?.slice(name.length + 1);
  return isToken(value) ? value : null;
}

export function sessionCookie(request, value = '', seconds = 0) {
  const { name, secure } = cookieOptions(request);
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`;
}

export async function readJson(request) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    throw new HttpError(403, 'Open ParcelDesk directly to submit this request.');
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Send a JSON request.');
  }
  if (!request.body) throw new HttpError(400, 'A request body is required.');

  const maxBytes = 2048;
  const buffer = new Uint8Array(maxBytes);
  const reader = request.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, 'This request is too large.');
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'Send a JSON object.');
    }
    return body;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'The request contains invalid JSON.');
  }
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Strict-Transport-Security': 'max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      ...headers
    }
  });
}

export function textField(value, label, maximum, minimum = 1) {
  if (typeof value !== 'string') throw new HttpError(422, `${label} is required.`);
  const cleaned = value.trim();
  if (cleaned.length < minimum || cleaned.length > maximum || /[\u0000-\u001f\u007f]/u.test(cleaned)) {
    throw new HttpError(422, `${label} must be ${minimum}–${maximum} characters.`);
  }
  return cleaned;
}

export function numberField(value, label, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new HttpError(422, `${label} must be a whole number from ${minimum} to ${maximum}.`);
  }
  return value;
}
