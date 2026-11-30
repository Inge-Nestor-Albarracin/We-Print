import type { NextFunction, Request, Response } from 'express';

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1);
  return hostHeader.split(':')[0] ?? '';
}

/**
 * La API sólo atiende a la propia estación:
 * - Host debe ser loopback (evita ataques de DNS rebinding).
 * - Si el navegador envía Origin, debe ser una de las direcciones locales permitidas,
 *   para que una página web cualquiera no pueda iniciar operaciones.
 */
export function localOnly(allowedOrigins: string[]) {
  const origins = new Set(allowedOrigins.map((origin) => origin.toLowerCase()));
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!LOCAL_HOSTNAMES.has(hostnameOf(req.headers.host).toLowerCase())) {
      res.status(403).json({ code: 'FORBIDDEN', message: 'La estación sólo acepta conexiones desde este mismo equipo.' });
      return;
    }
    const origin = req.headers.origin;
    if (origin && !origins.has(origin.toLowerCase())) {
      res.status(403).json({ code: 'FORBIDDEN', message: 'Origen no autorizado para operar la estación.', detail: origin });
      return;
    }
    next();
  };
}

export function defaultAllowedOrigins(port: number, extra = ''): string[] {
  const base = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  const devServer = ['http://127.0.0.1:5173', 'http://localhost:5173'];
  const configured = extra
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return [...base, ...devServer, ...configured];
}
