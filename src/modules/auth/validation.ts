import { ApiError } from "../../shared/errors/ApiError.js";

export function credentials(input: Record<string, unknown>, signup: boolean) {
  const allowed = signup ? ["email", "password", "image", "name"] : ["email", "password"];
  if (Object.keys(input).some(key => !allowed.includes(key))) {
    throw new ApiError(400, "UNEXPECTED_FIELD", "Only the requested account fields are allowed.");
  }
  const fields: Record<string, string> = {};
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const image = typeof input.image === "string" ? input.image.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) fields.email = "Enter a valid email.";
  if (!password || password.length > 128) fields.password = "Enter your password (up to 128 characters).";
  if (signup) {
    if (!name || name.length > 100) fields.name = "Enter a name of up to 100 characters.";
    if (password.length < 6 || !/[a-z]/.test(password) || !/[A-Z]/.test(password)) {
      fields.password = "Use at least six characters with uppercase and lowercase letters.";
    }
    const url = URL.canParse(image) ? new URL(image) : null;
    if (!url || url.protocol !== "https:" || url.username || url.password ||
        !/^https:\/\/\S+$/.test(image) || image.length > 2048) {
      fields.image = "Enter an HTTPS profile image URL.";
    }
  }
  if (Object.keys(fields).length) throw new ApiError(422, "INVALID_INPUT", "Check your details.", fields);
  return signup ? { email, password, name, image } : { email, password, rememberMe: true };
}
