INSERT INTO projects (id, code, name, countries, is_active)
VALUES
  ('project-western', 'WESTERN', 'Western', JSON_ARRAY('FR','BE','NL'), TRUE),
  ('project-nordic', 'NORDIC', 'Nordic', JSON_ARRAY('SE','NO','DK','FI'), TRUE),
  ('project-tgbst', 'TGBST', 'TGBST', JSON_ARRAY('TN'), TRUE)
ON DUPLICATE KEY UPDATE code = VALUES(code), name = VALUES(name), countries = VALUES(countries), is_active = VALUES(is_active);
