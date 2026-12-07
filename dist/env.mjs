// src/env.ts
function required(env, key) {
	const value = env[key];
	if (value === void 0) throw new Error(`Missing environment variable: ${key}`);
	return value;
}
export { required };
