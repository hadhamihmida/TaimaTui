const API_BASE = '/api/v1';

let currentAccessToken = null;

export function setAccessToken(token) {
  currentAccessToken = token;
}

export function getAccessToken() {
  return currentAccessToken;
}

export async function apiRequest(endpoint, options = {}) {
  const url = `${API_BASE}${endpoint}`;
  const headers = {
    ...options.headers,
  };

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  if (currentAccessToken) {
    headers['Authorization'] = `Bearer ${currentAccessToken}`;
  }

  const fetchOptions = {
    ...options,
    headers,
    credentials: 'include', // Transmet le cookie refresh_token
  };

  if (options.body && !(options.body instanceof FormData) && typeof options.body === 'object') {
    fetchOptions.body = JSON.stringify(options.body);
  }

  let response = await fetch(url, fetchOptions);

  // Tentative automatique de renouvellement de session sur 401 (sauf sur login / register / refresh)
  if (
    response.status === 401 &&
    !endpoint.startsWith('/auth/login') &&
    !endpoint.startsWith('/auth/register') &&
    !endpoint.startsWith('/auth/refresh')
  ) {
    try {
      const refreshRes = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });

      if (refreshRes.ok) {
        const refreshData = await refreshRes.json();
        setAccessToken(refreshData.accessToken);
        headers['Authorization'] = `Bearer ${refreshData.accessToken}`;
        response = await fetch(url, { ...fetchOptions, headers });
      }
    } catch (_refreshErr) {
      // Session expirée
    }
  }

  const contentType = response.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    data = await response.json();
  }

  if (!response.ok) {
    const error = new Error(data?.error?.message || 'Une erreur réseau est survenue.');
    error.status = response.status;
    error.code = data?.error?.code || 'UNKNOWN_ERROR';
    error.fields = data?.error?.fields;
    error.missing = data?.error?.missing;
    throw error;
  }

  return data;
}
