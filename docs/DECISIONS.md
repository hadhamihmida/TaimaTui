# Decision log

## Default decisions applied

- The repository was empty, so this project was started from scratch in a lightweight monorepo layout with a dedicated Express API and a React frontend.
- The stack remains: React on port 3000, Express on port 5000, and MySQL-ready schema artifacts under backend/migrations. A local in-memory fallback is used only for development/tests when MySQL is not available, while the SQL migration files remain authoritative for production deployment.
- The vendor onboarding and requester flows are implemented in a server-controlled, permission-checked API with shared validation schemas in a single `shared` package to avoid drift between backend and frontend.
- The project defaults to a secure but practical implementation: JWT access tokens short-lived, refresh cookies `httpOnly`/`Secure`/`SameSite=Strict`, password hashing with bcrypt (cost 12), and file storage under `backend/storage` with UUID-based names.
- Because no prior code or conventions existed in the repo, the implementation follows a clean production-ready structure with middleware, route modules, and migration-first data modeling.

## Planned execution order

1. Bootstrap monorepo, config, and migration skeleton.
2. Implement authentication, RBAC, and password reset flow.
3. Implement invitation issuance, validation, and vendor onboarding acceptance.
4. Implement vendor profile validation and document upload logic.
5. Implement submission, lifecycle statuses, and audit timeline.
6. Implement requester dashboard and dossier listing.
7. Implement UI shell, tokens, and translation scaffolding.
8. Run targeted tests, linting, and final verification.

## Key product decisions

- Vendor invitation links are single-use and expire in 7 days.
- Requester registration is public but must remain pending until admin approval; vendor invitations are the only creation path for vendor accounts.
- Any out-of-scope or ambiguous behavior defaults to the secure option: fail closed, log unauthorized attempts, and return 404-like non-disclosing responses for cross-tenant access attempts.
- The random token value is never stored, only a SHA-256 hash. The raw token is sent to the client via signed invitation link only.
- Document type validation is enforced by file magic bytes, with a no-op antivirus hook documented for later integration.
