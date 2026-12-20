/**
 * GOG Deploy — Cloudflare Workers + R2 Wildcard Static Hosting Edge Template
 *
 * Deploy separately via `wrangler deploy` once Cloudflare R2, wildcard DNS
 * (*.gogdeploy.com), and an edge KV/D1 routing lookup are configured.
 */

export interface Env {
  SITES_BUCKET: {
    get: (key: string) => Promise<{
      body: ReadableStream | null;
      httpMetadata?: { contentType?: string };
      size: number;
    } | null>;
  };
  BASE_DOMAIN: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    const base = env.BASE_DOMAIN.toLowerCase();

    if (!host.endsWith(`.${base}`)) {
      return new Response('GOG Deploy Edge Router', { status: 200 });
    }

    const slug = host.slice(0, -(base.length + 1));
    const cleanPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');

    // Lookup production deployment pointer via manifest JSON stored in R2
    const manifestObj = await env.SITES_BUCKET.get(`manifests/${slug}.json`);
    if (!manifestObj || !manifestObj.body) {
      return new Response('Site not published', { status: 404 });
    }

    const manifestText = await new Response(manifestObj.body).text();
    const manifest = JSON.parse(manifestText) as {
      deploymentKeyPrefix: string;
      spaFallback?: boolean;
    };

    let object = await env.SITES_BUCKET.get(`${manifest.deploymentKeyPrefix}/${cleanPath}`);
    if (!object && manifest.spaFallback && !cleanPath.includes('.')) {
      object = await env.SITES_BUCKET.get(`${manifest.deploymentKeyPrefix}/index.html`);
    }
    if (!object || !object.body) {
      return new Response('Asset not found', { status: 404 });
    }

    const headers = new Headers();
    headers.set('Content-Type', object.httpMetadata?.contentType || 'application/octet-stream');
    headers.set('Content-Length', String(object.size));
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set(
      'Cache-Control',
      cleanPath.endsWith('.html') ? 'no-cache' : 'public, max-age=31536000, immutable'
    );

    return new Response(object.body, { headers });
  },
};
