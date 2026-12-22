-- AI suggestions through the user's own OpenRouter account (see util/ai.js). Both optional: a
-- NULL model means util/ai.js DEFAULT_MODEL, a NULL description a generic prompt. The OpenRouter
-- key is not here: it lives envelope-encrypted in secrets under the field openrouter_key.

ALTER TABLE settings
  ADD COLUMN ai_model text,
  ADD COLUMN blog_description text;
