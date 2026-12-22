-- Bring-your-own AI provider: an OpenAI-compatible base URL and model, and a short description of
-- the blog for the prompt. All optional. The API key is not here: it lives encrypted in secrets
-- under the field 'ai_api_key' (see util/secrets.js).

ALTER TABLE settings
  ADD COLUMN ai_base_url text,
  ADD COLUMN ai_model text,
  ADD COLUMN blog_description text;
