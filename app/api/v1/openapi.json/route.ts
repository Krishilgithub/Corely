import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { API_KEY_SCOPES, apiKeyRateLimit } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

const errorSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: {
          type: "string",
          examples: ["missing_api_key", "invalid_api_key", "revoked_api_key", "expired_api_key", "insufficient_scope", "rate_limited", "invalid_request", "not_found", "budget_exhausted", "internal_error"],
        },
        message: { type: "string" },
      },
    },
  },
};

const errors = (codes: number[]) =>
  Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/E${c}` }]));

const documentSchema = {
  type: "object",
  properties: {
    id: { type: "string", format: "uuid" },
    sourceId: { type: "string", format: "uuid" },
    sourceType: { type: "string", examples: ["slack", "notion", "google_drive", "github"] },
    sourceName: { type: "string" },
    title: { type: "string" },
    fileType: { type: ["string", "null"] },
    url: { type: ["string", "null"], format: "uri" },
    indexStatus: { type: "string", enum: ["pending", "indexed", "failed"] },
    indexedAt: { type: ["string", "null"], format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
};

/** OpenAPI 3.1 description of the public API. Public (no key needed). */
function openApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Noviant API",
      version: "1.0.0",
      description:
        "Ask questions and search your company's connected knowledge. Authenticate with an API key created in Settings → API keys " +
        "(`Authorization: Bearer ck_live_…`). A key reads only sources shared with everyone in its workspace; private sources and " +
        `restricted documents are never visible to it. Each key may make ${apiKeyRateLimit()} requests per minute; over the limit the API answers 429 with Retry-After.`,
    },
    servers: [{ url: appUrl("/api/v1") }],
    security: [{ apiKey: [] }],
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "ck_live_…",
          description: `Scopes are set on the key: ${API_KEY_SCOPES.join(", ")}.`,
        },
      },
      schemas: { Error: errorSchema, Document: documentSchema },
      responses: {
        E400: { description: "Invalid request", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        E401: { description: "Missing, invalid, revoked or expired key", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        E402: { description: "Monthly AI budget used up", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        E403: { description: "Key lacks the scope", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        E404: { description: "Not found (or not visible to the key)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        E429: {
          description: "Rate limited",
          headers: { "Retry-After": { schema: { type: "integer" } } },
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
    paths: {
      "/ask": {
        post: {
          operationId: "ask",
          summary: "Answer a question with citations (scope: ask)",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["question"],
                  properties: {
                    question: { type: "string", maxLength: 4000 },
                    sourceIds: { type: "array", items: { type: "string", format: "uuid" }, description: "Only search these sources." },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "The answer",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: {
                        type: "object",
                        properties: {
                          answer: { type: "string", description: "Markdown with [n] citation markers." },
                          noKnowledge: { type: "boolean" },
                          model: { type: ["string", "null"] },
                          citations: {
                            type: "array",
                            items: {
                              type: "object",
                              properties: {
                                index: { type: "integer" },
                                cited: { type: "boolean" },
                                documentId: { type: "string", format: "uuid" },
                                sourceId: { type: "string", format: "uuid" },
                                sourceType: { type: ["string", "null"] },
                                title: { type: "string" },
                                url: { type: ["string", "null"] },
                                snippet: { type: "string" },
                                freshness: { type: "string", enum: ["Fresh", "Aged", "Stale"] },
                                updatedAt: { type: "string", format: "date-time" },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            ...errors([400, 401, 402, 403, 429]),
          },
        },
      },
      "/search": {
        post: {
          operationId: "search",
          summary: "Hybrid search over the knowledge base (scope: search)",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["query"],
                  properties: {
                    query: { type: "string", maxLength: 500 },
                    limit: { type: "integer", minimum: 1, maximum: 20, default: 8 },
                    sourceIds: { type: "array", items: { type: "string", format: "uuid" } },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Matching passages, best first",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: {
                        type: "object",
                        properties: {
                          results: {
                            type: "array",
                            items: {
                              type: "object",
                              properties: {
                                chunkId: { type: "string" },
                                documentId: { type: "string" },
                                sourceId: { type: "string" },
                                title: { type: "string" },
                                url: { type: ["string", "null"] },
                                sourceType: { type: ["string", "null"] },
                                snippet: { type: "string" },
                                score: { type: "number" },
                                matchedBy: { type: "array", items: { type: "string", enum: ["vector", "keyword", "identifier"] } },
                                updatedAt: { type: ["string", "null"], format: "date-time" },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            ...errors([400, 401, 403, 429]),
          },
        },
      },
      "/documents": {
        get: {
          operationId: "listDocuments",
          summary: "List document metadata (scope: documents:read)",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
            { name: "cursor", in: "query", schema: { type: "string", format: "uuid" }, description: "nextCursor from the previous page" },
            { name: "sourceId", in: "query", schema: { type: "string", format: "uuid" } },
            { name: "q", in: "query", schema: { type: "string" }, description: "Title contains" },
          ],
          responses: {
            "200": {
              description: "A page of documents",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: {
                        type: "object",
                        properties: {
                          documents: { type: "array", items: { $ref: "#/components/schemas/Document" } },
                          nextCursor: { type: ["string", "null"] },
                        },
                      },
                    },
                  },
                },
              },
            },
            ...errors([400, 401, 403, 429]),
          },
        },
      },
      "/documents/{id}": {
        get: {
          operationId: "getDocument",
          summary: "One document's metadata (scope: documents:read)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: {
            "200": {
              description: "The document",
              content: {
                "application/json": {
                  schema: { type: "object", properties: { data: { type: "object", properties: { document: { $ref: "#/components/schemas/Document" } } } } },
                },
              },
            },
            ...errors([401, 403, 404, 429]),
          },
        },
      },
      "/sources": {
        get: {
          operationId: "listSources",
          summary: "Sources shared with everyone (scope: sources:read)",
          responses: {
            "200": {
              description: "Sources",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: {
                        type: "object",
                        properties: {
                          sources: {
                            type: "array",
                            items: {
                              type: "object",
                              properties: {
                                id: { type: "string", format: "uuid" },
                                type: { type: "string" },
                                name: { type: "string" },
                                status: { type: "string" },
                                documents: { type: "integer" },
                                lastSyncedAt: { type: ["string", "null"], format: "date-time" },
                                createdAt: { type: "string", format: "date-time" },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            ...errors([401, 403, 429]),
          },
        },
      },
    },
  };
}

export async function GET() {
  return NextResponse.json(openApiSpec(), { headers: { "Cache-Control": "public, max-age=300" } });
}
