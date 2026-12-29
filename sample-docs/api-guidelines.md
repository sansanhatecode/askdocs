# API Guidelines

Conventions for REST APIs built at Northwind Labs.

## Naming and versioning

Use plural nouns for resources, for example /orders and /orders/{id}. Put the major version in the path: /v1/orders. A breaking change needs a new major version, and the old version stays available for at least 6 months.

Field names in JSON are camelCase. Timestamps are ISO 8601 strings in UTC.

## Pagination

List endpoints use cursor pagination with the query parameters `limit` and `cursor`. The default limit is 20 and the maximum is 100. The response includes `nextCursor`, which is null on the last page.

## Errors

Errors are returned as JSON with the fields `code`, `message` and `requestId`. Use 400 for validation errors, 401 when the caller is not authenticated, 403 when authenticated but not allowed, 404 for a missing resource, 409 for a conflict and 429 when rate limited.

Never return stack traces or SQL in an error response.

## Rate limiting

Public endpoints are limited to 100 requests per minute per API key. When the limit is exceeded, return 429 with a Retry-After header in seconds.

## Idempotency

POST endpoints that create a payment or an order must accept an Idempotency-Key header. Keys are stored for 24 hours; a repeated request with the same key returns the original response.

## Authentication

Services authenticate with OAuth 2.0 client credentials. Access tokens expire after 15 minutes. Do not put tokens or personal data in URLs, because URLs end up in logs.
