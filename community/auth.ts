export interface AppConfig {
  APP_ID: string
  INSTALLATION_ID: string
  APP_PRIVATE_KEY: string
  REPO: string
  BOT: string
}

const pem = /^-----BEGIN PRIVATE KEY-----\r?\n([A-Za-z0-9+/=\s]+)\r?\n-----END PRIVATE KEY-----$/
export function configured(env: AppConfig) {
  return /^[1-9]\d*$/.test(env.APP_ID) && /^[1-9]\d*$/.test(env.INSTALLATION_ID) &&
    /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(env.REPO) && /^[\w-]+\[bot\]$/.test(env.BOT) &&
    typeof env.APP_PRIVATE_KEY === 'string' && pem.test(env.APP_PRIVATE_KEY.trim())
}

const encoder = new TextEncoder()
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
const encode = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)))

async function appJwt(env: AppConfig) {
  const der = atob(pem.exec(env.APP_PRIVATE_KEY.trim())![1].replace(/\s/g, ''))
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(der, c => c.charCodeAt(0)), algorithm, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const header = encode({ alg: 'RS256', typ: 'JWT' })
  const claims = encode({ iss: env.APP_ID, iat: now - 60, exp: now + 480 })
  const input = `${header}.${claims}`
  const signature = await crypto.subtle.sign(algorithm.name, key, encoder.encode(input))
  return `${input}.${base64url(new Uint8Array(signature))}`
}

async function request(path: string, bearer: string, body?: unknown, method = body ? 'POST' : 'GET') {
  return fetch('https://api.github.com' + path, {
    method, redirect: 'manual', signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Bearer ${bearer}`, 'User-Agent': 'PromptStudio-Community',
      Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

// Keep only completed exchanges in the isolate; never share in-flight request I/O.
const tokens = new WeakMap<AppConfig, { token: string, expires: number }>()
async function installation(env: AppConfig) {
  const cached = tokens.get(env)
  if (cached && cached.expires > Date.now() + 60000) return cached
  const response = await request(`/app/installations/${env.INSTALLATION_ID}/access_tokens`, await appJwt(env), {
    repositories: [env.REPO.split('/')[1]], permissions: { issues: 'write' },
  })
  if (!response.ok) throw Error('Installation ' + response.status)
  const { token, expires_at, repositories, permissions } = await response.json()
  const expires = Date.parse(expires_at)
  if (typeof token !== 'string' || !token || !(expires > Date.now() + 60000) ||
      (repositories && (repositories.length !== 1 || repositories[0].full_name !== env.REPO)) ||
      (permissions && (permissions.issues !== 'write' ||
        Object.keys(permissions).some(k => k !== 'issues' && !(k === 'metadata' && permissions[k] === 'read'))))) {
    throw Error('Invalid installation response')
  }
  const result = { token, expires }
  tokens.set(env, result)
  return result
}

export class GitHubNotFound extends Error {}

export async function github(env: AppConfig, path: string, body?: unknown, method?: 'PATCH') {
  const auth = await installation(env)
  const response = await request(path, auth.token, body, method)
  // Invalidate for the next caller, but never automatically replay a publication.
  if (response.status === 401 && tokens.get(env) === auth) tokens.delete(env)
  if (response.status === 404) throw new GitHubNotFound()
  if (!response.ok) throw Error('GitHub ' + response.status)
  return response.json()
}
