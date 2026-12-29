import { Router, type Request } from 'express';
import { PlatformError, addPlatform, checkPlatform, platformById, platformNumbers, platformsView, removePlatform, updatePlatform } from '../platforms.js';
import { audit } from '../store.js';
import { HttpError, wrap } from './http.js';

/** «منصاتي» → the platforms the user added: the list with how each is doing, adding, changing, removing, a check now, and a platform's own numbers. Behind MAAI's sign-in like everything under /api. */
export const platforms = Router();

/** Does the change, then answers with the whole list as it now is. A mistake in what was typed is a 400 with its words. */
const change = (fn: (req: Request) => unknown) =>
  wrap(async (req, res) => {
    try {
      await fn(req);
    } catch (error) {
      if (error instanceof PlatformError) throw new HttpError(error.message === 'Not found' ? 404 : 400, error.message);
      throw error;
    }
    res.json({ platforms: platformsView() });
  });

platforms.get('/platforms', (_req, res) => res.json({ platforms: platformsView() }));

platforms.post('/platforms', change(async (req) => {
  const p = addPlatform(req.body ?? {});
  audit(`Platform added to follow: ${p.name}`, 'You', 'done');
  // Its first check, so the card does not open empty.
  await checkPlatform(p);
}));

platforms.patch('/platforms/:id', change(async (req) => {
  const before = platformById(req.params.id).url;
  const p = updatePlatform(req.params.id, req.body ?? {});
  audit(`Platform changed: ${p.name}`, 'You', 'done');
  if (p.url !== before) await checkPlatform(p);
}));

platforms.delete('/platforms/:id', change((req) => audit(`Platform removed: ${removePlatform(req.params.id).name}`, 'You', 'done')));

platforms.post('/platforms/:id/check', change((req) => checkPlatform(platformById(req.params.id))));

platforms.get('/platforms/:id/numbers', wrap(async (req, res) => {
  try {
    res.json(await platformNumbers(req.params.id, Number(req.query.days), req.query.fresh === '1'));
  } catch (error) {
    if (error instanceof PlatformError) throw new HttpError(error.message === 'Not found' ? 404 : 400, error.message);
    throw error;
  }
}));
