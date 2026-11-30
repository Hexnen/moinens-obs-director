export const MODULE_ID = "moinens-obs-director";
export const CHANNEL = `module.${MODULE_ID}`;
/** A setting (undefined when not registered yet). */
export const S = (k) => { try { return game.settings.get(MODULE_ID, k); } catch { return undefined; } };
export const T = (k, data) => (data ? game.i18n.format(`OBSD.${k}`, data) : game.i18n.localize(`OBSD.${k}`));
/** The Kamera user id: the world setting, else the first user flagged `camera`. */
export function cameraUserId() {
  const id = S("cameraUser");
  if (id && game.users?.get(id)) return id;
  return game.users?.find((u) => u.getFlag?.(MODULE_ID, "camera") === true)?.id ?? "";
}
/** The shared marker other modules may check: this user is the recording camera (a spectator, not a player at the table). */
export function isCameraUser(user) {
  if (!user) return false;
  return user.id === cameraUserId() || user.getFlag?.(MODULE_ID, "camera") === true;
}
