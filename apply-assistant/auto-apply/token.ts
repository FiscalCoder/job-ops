export {};
// Runs inside the Job Ops container (auto-apply.sh pipes it in): a login for one round, good for
// two hours, so no password is kept on the server. The output is never logged.
const at = "/app/orchestrator/src/server";
const { signToken } = await import(`${at}/auth/jwt.ts`);
const { getUserById } = await import(`${at}/repositories/users.ts`);

const user = await getUserById(process.env.APPLY_USER ?? "");
if (!user || user.isDisabled) throw new Error("No such user");
const { token } = await signToken({
  sub: user.id,
  userId: user.id,
  tenantId: process.env.APPLY_TENANT ?? "",
  username: user.username,
  isSystemAdmin: user.isSystemAdmin,
});
process.stdout.write(`TOKEN=${token}\n`);
process.exit(0);
