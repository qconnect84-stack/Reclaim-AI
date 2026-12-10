export function resolveDisposableTestDatabase(env: NodeJS.ProcessEnv): string {
  const raw = env.TEST_DATABASE_URL?.trim() ?? '';
  if (!raw) return '';
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) || !/^reclaim_test_[a-z0-9_]+$/i.test(database)) {
    throw new Error('PostgreSQL integration tests require a dedicated LOCAL database named reclaim_test_<suffix>.');
  }
  if (env.ALLOW_TEST_DATABASE_RESET !== database) throw new Error('Set ALLOW_TEST_DATABASE_RESET to the exact disposable test database name.');
  if (env.DATABASE_URL) {
    const app = new URL(env.DATABASE_URL);
    const isLoopback = (name: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(name.toLowerCase());
    const sameHost = app.hostname.toLowerCase() === host || (isLoopback(app.hostname) && isLoopback(host));
    if (sameHost && (app.port || '5432') === (url.port || '5432') && decodeURIComponent(app.pathname) === decodeURIComponent(url.pathname)) {
      throw new Error('The test database must differ from the application database.');
    }
  }
  return raw;
}