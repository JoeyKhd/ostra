export { ModelEndpointAdapter } from "./model-endpoint-adapter.ts";
export type { ModelEndpointAdapterOptions } from "./model-endpoint-adapter.ts";
// The guard lives in the SDK now, shared with the registry's check and the library's calls out.
export { assertPublicEndpoint, isPrivateAddress } from "@ostra/adapter-sdk";
export type { EndpointGuardOptions as GuardOptions, AddressResolver as Resolver, VettedAddress } from "@ostra/adapter-sdk";
export {
  bundledCatalogSchema,
  catalogEntries,
  idVariants,
  loadBundledCatalog,
  logoPathFor,
  matchModelsToCatalog,
  modelsDevCatalogSchema,
  parseModelsDevCatalog,
} from "./catalog.ts";
export type { BundledCatalog, ModelsDevCatalog } from "./catalog.ts";
