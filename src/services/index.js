import { apiRequest } from "./apiClient.js";
import { createDomainServices } from "./domainServices.js";

export { ApiError, apiRequest } from "./apiClient.js";
export { createDomainServices } from "./domainServices.js";

export const services = createDomainServices(apiRequest);
