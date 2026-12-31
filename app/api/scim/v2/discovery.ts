/** Static SCIM discovery documents (RFC 7643 §5–7). */
import { appUrl } from "@/lib/app-url";
import { SCIM_GROUP_SCHEMA, SCIM_USER_SCHEMA, MAX_PAGE } from "@/lib/sso/scim";

export function serviceProviderConfig() {
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    documentationUri: appUrl("/dashboard/settings/sso"),
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_PAGE },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      { type: "oauthbearertoken", name: "Bearer token", description: "A SCIM token from Noviant Settings → Single sign-on", primary: true },
    ],
    meta: { resourceType: "ServiceProviderConfig", location: appUrl("/api/scim/v2/ServiceProviderConfig") },
  };
}

export function resourceTypes() {
  return [
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
      id: "User",
      name: "User",
      endpoint: "/Users",
      schema: SCIM_USER_SCHEMA,
      meta: { resourceType: "ResourceType", location: appUrl("/api/scim/v2/ResourceTypes/User") },
    },
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
      id: "Group",
      name: "Group",
      endpoint: "/Groups",
      schema: SCIM_GROUP_SCHEMA,
      meta: { resourceType: "ResourceType", location: appUrl("/api/scim/v2/ResourceTypes/Group") },
    },
  ];
}

const attr = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
  name,
  type,
  multiValued: false,
  required: false,
  caseExact: false,
  mutability: "readWrite",
  returned: "default",
  uniqueness: "none",
  ...extra,
});

export function schemas() {
  return [
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
      id: SCIM_USER_SCHEMA,
      name: "User",
      description: "A member of the Noviant workspace",
      attributes: [
        attr("userName", "string", { required: true, uniqueness: "server" }),
        attr("name", "complex", { subAttributes: [attr("formatted", "string"), attr("givenName", "string"), attr("familyName", "string")] }),
        attr("displayName", "string"),
        attr("emails", "complex", { multiValued: true, subAttributes: [attr("value", "string"), attr("type", "string"), attr("primary", "boolean")] }),
        attr("active", "boolean"),
        attr("externalId", "string", { caseExact: true }),
        attr("groups", "complex", { multiValued: true, mutability: "readOnly", subAttributes: [attr("value", "string"), attr("display", "string")] }),
      ],
      meta: { resourceType: "Schema", location: appUrl(`/api/scim/v2/Schemas/${SCIM_USER_SCHEMA}`) },
    },
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
      id: SCIM_GROUP_SCHEMA,
      name: "Group",
      description: "A Noviant team",
      attributes: [
        attr("displayName", "string", { required: true }),
        attr("externalId", "string", { caseExact: true }),
        attr("members", "complex", { multiValued: true, subAttributes: [attr("value", "string"), attr("display", "string")] }),
      ],
      meta: { resourceType: "Schema", location: appUrl(`/api/scim/v2/Schemas/${SCIM_GROUP_SCHEMA}`) },
    },
  ];
}
