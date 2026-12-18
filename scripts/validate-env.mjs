import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PRODUCTION_API_URL = 'https://bazaar-guru.onrender.com';

const IGNORE_DIRS = new Set(['node_modules', 'dist', '.git', '.expo', 'build', 'coverage']);
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json']);

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (CODE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function findServiceRoleJwt(content) {
  const jwtMatches = content.match(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g) || [];
  for (const token of jwtMatches) {
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      if (payload?.role === 'service_role') {
        return true;
      }
    } catch {
      // Ignore malformed JWT-like strings
    }
  }
  return false;
}

const errors = [];

// 1. Verify .gitignore excludes .env files
const gitignorePath = path.join(ROOT, '.gitignore');
const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
if (!gitignore.split(/\r?\n/).some((line) => line.trim() === '.env*' || line.trim() === '.env')) {
  errors.push('.gitignore must exclude .env / .env* so credentials cannot be committed.');
}

// 2. Verify client bundles (apps/mobile, src, packages) contain no service_role secrets or server credentials
const clientDirs = ['apps/mobile', 'src', 'packages'].map((d) => path.join(ROOT, d));
const forbiddenPatterns = [
  { name: 'sb_secret_ literal', regex: /sb_secret_[A-Za-z0-9_-]{8,}/ },
  { name: 'xkeysib- Brevo API key literal', regex: /xkeysib-[A-Za-z0-9_-]{8,}/ },
  { name: 'PostgreSQL connection string', regex: /postgresql:\/\/[^\s'"]+/ },
  { name: 'EXPO_PUBLIC secret env var', regex: /EXPO_PUBLIC_[A-Z0-9_]*(SECRET|SERVICE_ROLE)/ },
  { name: 'VITE secret env var', regex: /VITE_[A-Z0-9_]*(SECRET|SERVICE_ROLE|BREVO)/ },
  { name: 'process.env server secret reference in client', regex: /process\.env\.(SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|BREVO_API_KEY)/ },
  { name: 'DEFAULT_SUPABASE_SECRET_KEY identifier', regex: /DEFAULT_SUPABASE_SECRET_KEY/ },
];

for (const dir of clientDirs) {
  for (const file of walkFiles(dir)) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    if (findServiceRoleJwt(content)) {
      errors.push(`Forbidden service_role JWT detected in client file: ${rel}`);
    }
    for (const rule of forbiddenPatterns) {
      if (rule.regex.test(content)) {
        errors.push(`Forbidden pattern (${rule.name}) detected in client file: ${rel}`);
      }
    }
  }
}

// 3. Verify server/ does not hardcode DEFAULT_SUPABASE_SECRET_KEY or fallback service_role JWTs
for (const file of walkFiles(path.join(ROOT, 'server'))) {
  const content = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);
  if (/DEFAULT_SUPABASE_SECRET_KEY/.test(content)) {
    errors.push(`Hardcoded secret constant DEFAULT_SUPABASE_SECRET_KEY found in ${rel}`);
  }
  if (findServiceRoleJwt(content)) {
    errors.push(`Hardcoded service_role JWT found in ${rel}`);
  }
}

// 4. Validate Mobile environment separation when EXPO_PUBLIC_ENV is explicitly set
const mobileEnv = String(process.env.EXPO_PUBLIC_ENV || '').trim().toLowerCase();
if (mobileEnv === 'staging' || mobileEnv === 'production') {
  const apiUrl = String(process.env.EXPO_PUBLIC_API_URL || '').trim();
  const supaUrl = String(process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim();
  const anonKey = String(process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim();

  if (!apiUrl || !supaUrl || !anonKey) {
    errors.push(
      `EXPO_PUBLIC_ENV=${mobileEnv} requires EXPO_PUBLIC_API_URL, EXPO_PUBLIC_SUPABASE_URL, and EXPO_PUBLIC_SUPABASE_ANON_KEY.`
    );
  } else {
    if (mobileEnv === 'staging') {
      if (apiUrl.replace(/\/+$/, '') === PRODUCTION_API_URL) {
        errors.push('Staging build cannot point EXPO_PUBLIC_API_URL to production Render backend.');
      }
      if (apiUrl.includes('localhost') || apiUrl.includes('127.0.0.1')) {
        errors.push('Staging build cannot point EXPO_PUBLIC_API_URL to localhost.');
      }
    }
    if (mobileEnv === 'production') {
      if (apiUrl.includes('localhost') || apiUrl.includes('127.0.0.1') || apiUrl.includes('staging')) {
        errors.push('Production build cannot point EXPO_PUBLIC_API_URL to localhost or staging.');
      }
    }
  }
}

// 5. Strict server check when requested (--strict-server)
if (process.argv.includes('--strict-server')) {
  for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY']) {
    if (!String(process.env[key] || '').trim()) {
      errors.push(`Missing required server environment variable: ${key}`);
    }
  }
}

if (errors.length > 0) {
  console.error('❌ Environment & secret validation failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`✅ Environment & secret hygiene check passed${mobileEnv ? ` (EXPO_PUBLIC_ENV=${mobileEnv})` : ''}.`);
