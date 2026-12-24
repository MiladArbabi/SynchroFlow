/** GH-1392 — HTTP surface of phone sign-in and task handoff. All rules live in services/phone. */
import type { CookieOptions, Request, Response } from 'express';
import { PHONE_API_PATH, PHONE_POLICY } from '@lasyncro/backend-core/services/phone-session.service.js';
import { audit } from '../../utils/audit.js';
import { rateLimit } from '../../utils/rateLimit.js';
import {
  cancelPhoneCode, describePhoneCode, describePhoneSession, endPhoneSession, issuePhoneCode, listPhoneWorkers, PhoneFailure,
  previewPhoneCode, recordPhoneActivity, refreshPhoneSession, startPhoneSession, verifyPhonePassword,
} from '../../services/phone/phoneSession.service.js';
import { activatePhoneTask, describeTaskDevice, takeBackTask } from '../../services/phone/taskDeviceLock.service.js';

const REFRESH_COOKIE = 'phoneRefreshToken';
const CLAIM_COOKIE = 'phoneClaim';
/** Sent to the phone API only, so the phone and computer sign-ins of one browser never meet. */
const cookie = (): CookieOptions => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict', path: PHONE_API_PATH });

const handle = (action: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  try { await action(req, res); }
  catch (error) {
    if (error instanceof PhoneFailure) {
      if (error.code === 'PHONE_SESSION_ENDED') res.clearCookie(REFRESH_COOKIE, cookie());
      return res.status(error.status).json({ error: error.code, ...error.details });
    }
    console.error('[phone] request failed', error instanceof Error ? error.name : 'unknown');
    return res.status(503).json({ error: 'PHONE_TEMPORARILY_UNAVAILABLE', retryable: true });
  }
};
function limitByAddress(req: Request, action: string, perMinute: number) {
  const ip = req.headers['x-forwarded-for']?.toString() || req.socket.remoteAddress || 'unknown';
  if (!rateLimit(`phone:${action}:${ip}`, perMinute, 60_000)) throw new PhoneFailure(429, 'TOO_MANY_REQUESTS', { retryAfter: 60 });
}
const actor = (req: Request) => ({ shopId: req.user!.shopId!, userId: req.user!.userId, roles: req.user!.roles ?? [] });

export const createCode = handle(async (req, res) => {
  if (!req.user?.signIn || req.user.actorType !== 'shop_user') throw new PhoneFailure(403, 'PHONE_CODE_NEEDS_COMPUTER');
  if (!rateLimit(`phone:code:${req.user.userId}`, 30, 60_000)) throw new PhoneFailure(429, 'TOO_MANY_REQUESTS', { retryAfter: 60 });
  const issued = await issuePhoneCode({ ...actor(req), signIn: req.user.signIn }, { workerId: req.body?.workerId, scope: req.body?.scope });
  audit({ level: 'INFO', event: 'phone_code_issued', userId: req.user.userId, shopId: req.user.shopId,
    metadata: { phoneSessionId: issued.id, workerId: issued.workerId } });
  res.status(201).json(issued);
});

export const listWorkers = handle(async (req, res) => { res.json({ workers: await listPhoneWorkers(actor(req)) }); });

export const getCode = handle(async (req, res) => { res.json(await describePhoneCode(actor(req), req.params.id)); });

export const cancelCode = handle(async (req, res) => {
  const result = await cancelPhoneCode(actor(req), req.params.id);
  if (result.cancelled) audit({ level: 'INFO', event: 'phone_code_cancelled', userId: req.user!.userId, shopId: req.user!.shopId,
    metadata: { phoneSessionId: req.params.id } });
  res.json(result);
});

export const previewCode = handle(async (req, res) => {
  limitByAddress(req, 'preview', 30);
  res.json(await previewPhoneCode(req.body?.code, req.cookies?.refreshToken));
});

export const verifyCode = handle(async (req, res) => {
  limitByAddress(req, 'verify', 10);
  const { claim } = await verifyPhonePassword(req.body?.code, req.body?.password, req.cookies?.refreshToken);
  res.cookie(CLAIM_COOKIE, claim, { ...cookie(), maxAge: PHONE_POLICY.claimSeconds * 1000 });
  res.json({ verified: true });
});

export const startSession = handle(async (req, res) => {
  limitByAddress(req, 'start', 10);
  const tokens = await startPhoneSession({ code: req.body?.code, requestKey: req.body?.requestKey,
    claim: req.cookies?.[CLAIM_COOKIE], signInToken: req.cookies?.refreshToken });
  res.clearCookie(CLAIM_COOKIE, cookie());
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...cookie(), expires: tokens.endsAt });
  res.status(201).json({ accessToken: tokens.accessToken, endsAt: tokens.endsAt });
});

export const refreshSession = handle(async (req, res) => {
  limitByAddress(req, 'refresh', 10);
  const tokens = await refreshPhoneSession(req.cookies?.[REFRESH_COOKIE], req.body?.requestKey);
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...cookie(), expires: tokens.endsAt });
  res.json({ accessToken: tokens.accessToken, endsAt: tokens.endsAt });
});

export const endFromComputer = handle(async (req, res) => {
  await endPhoneSession(actor(req), req.params.id, 'ended_on_computer');
  audit({ level: 'INFO', event: 'phone_session_ended', userId: req.user!.userId, shopId: req.user!.shopId,
    metadata: { phoneSessionId: req.params.id } });
  res.json({ ended: true });
});

export const getSession = handle(async (req, res) => {
  if (!req.user?.phone) throw new PhoneFailure(403, 'PHONE_SESSION_REQUIRED');
  res.json(await describePhoneSession(req.user.shopId!, req.user.phone.sessionId));
});

export const recordActivity = handle(async (req, res) => {
  if (!req.user?.phone) throw new PhoneFailure(403, 'PHONE_SESSION_REQUIRED');
  await recordPhoneActivity(req.user.shopId!, req.user.phone.sessionId);
  res.json({ recorded: true });
});

export const endFromPhone = handle(async (req, res) => {
  if (!req.user?.phone) throw new PhoneFailure(403, 'PHONE_SESSION_REQUIRED');
  await endPhoneSession(actor(req), req.user.phone.sessionId, 'ended_on_phone');
  res.clearCookie(REFRESH_COOKIE, cookie());
  res.json({ ended: true });
});

export const activateTask = handle(async (req, res) => {
  if (!req.user?.phone) throw new PhoneFailure(403, 'PHONE_SESSION_REQUIRED');
  res.json(await activatePhoneTask(actor(req), req.user.phone, req.body?.taskType, req.body?.taskId));
});

export const takeTaskBack = handle(async (req, res) => {
  res.json(await takeBackTask(actor(req), req.body?.taskType, req.body?.taskId));
});

export const getTaskDevice = handle(async (req, res) => {
  res.json(await describeTaskDevice(actor(req), req.params.taskType, req.params.taskId));
});
