const configuredBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest(path, options = {}) {
  if (!configuredBaseUrl) {
    throw new Error("VITE_API_BASE_URL must be configured before making API requests.");
  }
  if (typeof path !== "string" || !path.trim()) {
    throw new TypeError("An API path is required.");
  }

  const { method = "GET", headers = {}, body, signal } = options;
  const url = new URL(path.replace(/^\/+/, ""), `${configuredBaseUrl.replace(/\/+$/, "")}/`);
  const requestHeaders = new Headers(headers);
  const isFormData = typeof FormData !== "undefined" && body instanceof FormData;

  if (body !== undefined && !isFormData && !requestHeaders.has("Content-Type")) {
    requestHeaders.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : isFormData || typeof body === "string" ? body : JSON.stringify(body),
    signal,
  });
  const responseText = await response.text();
  const contentType = response.headers.get("content-type") || "";
  const data = responseText
    ? contentType.includes("application/json")
      ? JSON.parse(responseText)
      : responseText
    : null;

  if (!response.ok) {
    const detail = typeof data === "string" ? data : data?.message || response.statusText;
    throw new ApiError(`API request failed (${response.status}): ${detail}`, response.status, data);
  }

  return data;
}
