const API_BASE = '/api/v1';

let currentAccessToken = null;
let refreshPromise = null;
let isLoggingOut = false;

/**
 * Décode le payload d'un JWT pour extraire le timestamp d'expiration (en secondes)
 */
export function parseJwtExp(token) {
  if (!token) return null;
  try {
    const base64Url = token.split('.')[1];
    if (!base64Url) return null;
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    if (typeof window === 'undefined' || !window.atob) return null;
    const jsonPayload = decodeURIComponent(
      window.atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    const parsed = JSON.parse(jsonPayload);
    return typeof parsed.exp === 'number' ? parsed.exp : null;
  } catch (_e) {
    return null;
  }
}

/**
 * Récupère le token d'accès (en mémoire ou sessionStorage propre à l'onglet)
 */
export function getStoredAccessToken() {
  if (currentAccessToken) return currentAccessToken;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      currentAccessToken = window.sessionStorage.getItem('taima_access_token') || null;
    }
  } catch (_e) {
    // Ignorer si indisponible
  }
  return currentAccessToken;
}

/**
 * Récupère le refresh token stocké dans le sessionStorage de l'onglet
 */
export function getStoredRefreshToken() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage.getItem('taima_refresh_token') || null;
    }
  } catch (_e) {
    // Ignorer si indisponible
  }
  return null;
}

/**
 * Récupère l'utilisateur stocké dans le sessionStorage de l'onglet
 */
export function getStoredUser() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem('taima_user');
      return raw ? JSON.parse(raw) : null;
    }
  } catch (_e) {
    // Ignorer si indisponible
  }
  return null;
}

/**
 * Récupère la date d'expiration (en secondes UNIX) stockée
 */
export function getStoredTokenExp() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem('taima_token_exp');
      return raw ? Number(raw) : null;
    }
  } catch (_e) {
    // Ignorer si indisponible
  }
  return null;
}

/**
 * Sauvegarde la session dans le sessionStorage propre à l'onglet (isolation multi-onglets)
 */
export function saveSession({ accessToken, refreshToken, user, exp, expiresIn }) {
  currentAccessToken = accessToken || null;
  isLoggingOut = false;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (accessToken) {
        window.sessionStorage.setItem('taima_access_token', accessToken);
      } else {
        window.sessionStorage.removeItem('taima_access_token');
      }

      if (refreshToken) {
        window.sessionStorage.setItem('taima_refresh_token', refreshToken);
      } else if (refreshToken === null) {
        window.sessionStorage.removeItem('taima_refresh_token');
      }

      if (user) {
        window.sessionStorage.setItem('taima_user', JSON.stringify(user));
      } else if (user === null) {
        window.sessionStorage.removeItem('taima_user');
      }

      let finalExp = exp;
      if (!finalExp && expiresIn) {
        finalExp = Math.floor(Date.now() / 1000) + expiresIn;
      }
      if (!finalExp && accessToken) {
        finalExp = parseJwtExp(accessToken);
      }
      if (finalExp) {
        window.sessionStorage.setItem('taima_token_exp', String(finalExp));
      } else {
        window.sessionStorage.removeItem('taima_token_exp');
      }
    }
  } catch (_e) {
    // Ignorer si quota ou indisponible
  }
}

/**
 * Nettoyage local complet de la session
 */
export function clearSession() {
  currentAccessToken = null;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem('taima_access_token');
      window.sessionStorage.removeItem('taima_refresh_token');
      window.sessionStorage.removeItem('taima_user');
      window.sessionStorage.removeItem('taima_token_exp');
    }
  } catch (_e) {
    // Ignorer
  }
}

export function setAccessToken(token) {
  currentAccessToken = token || null;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (token) {
        window.sessionStorage.setItem('taima_access_token', token);
        const exp = parseJwtExp(token);
        if (exp) {
          window.sessionStorage.setItem('taima_token_exp', String(exp));
        }
      } else {
        window.sessionStorage.removeItem('taima_access_token');
        window.sessionStorage.removeItem('taima_token_exp');
      }
    }
  } catch (_e) {
    // Ignorer
  }
}

export function getAccessToken() {
  return getStoredAccessToken();
}

/**
 * Renouvellement silencieux du jeton avec promesse partagée, isolation sessionStorage,
 * retry avec backoff exponentiel sur 429/réseau et protection contre les boucles de redirection.
 */
export async function performSilentRefresh() {
  // Pendant un refresh, toutes les requêtes de l'onglet attendent la même promesse partagée
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    const refreshToken = getStoredRefreshToken();

    // Boucle de tentative avec backoff exponentiel (2s, 4s, 8s) pour 429 et erreurs réseau
    const maxRetries = 3;
    let attempt = 0;
    let backoffDelay = 2000;

    while (attempt <= maxRetries) {
      try {
        const response = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ refreshToken }),
        });

        // Succès : mise à jour silencieuse
        if (response.ok) {
          const data = await response.json();
          saveSession({
            accessToken: data.accessToken,
            refreshToken: data.refreshToken,
            user: data.user,
            exp: data.exp,
            expiresIn: data.expiresIn,
          });

          // Notifier l'application en direct (AuthContext, SocketContext)
          if (typeof window !== 'undefined' && window.CustomEvent) {
            window.dispatchEvent(
              new window.CustomEvent('taima:token_refreshed', {
                detail: {
                  accessToken: data.accessToken,
                  refreshToken: data.refreshToken,
                  user: data.user,
                  exp: data.exp,
                  expiresIn: data.expiresIn,
                },
              })
            );
          }

          return data;
        }

        // Erreurs d'authentification terminales (401, 403) : session expirée ou révoquée
        if (response.status === 401 || response.status === 403) {
          // Nettoyer localement la session sans appeler /auth/logout (protection anti-boucle)
          clearSession();

          if (!isLoggingOut) {
            isLoggingOut = true;
            if (typeof window !== 'undefined') {
              if (window.CustomEvent) {
                window.dispatchEvent(new window.CustomEvent('taima:session_expired'));
              }
              const currentPath = window.location.pathname;
              if (
                !currentPath.startsWith('/login') &&
                !currentPath.startsWith('/register') &&
                !currentPath.startsWith('/reset-password') &&
                !currentPath.startsWith('/onboarding')
              ) {
                window.location.href = '/login';
              }
            }
          }

          const authErr = new Error('Session expirée');
          authErr.status = response.status;
          throw authErr;
        }

        // Rate limit 429 ou erreur serveur 5xx
        if (response.status === 429 || response.status >= 500) {
          attempt++;
          if (attempt > maxRetries) {
            if (typeof window !== 'undefined' && window.CustomEvent) {
              window.dispatchEvent(
                new window.CustomEvent('taima:connection_unstable', {
                  detail: { message: 'Connexion instable' },
                })
              );
            }
            const rateErr = new Error(response.status === 429 ? 'Trop de requêtes' : 'Erreur serveur');
            rateErr.status = response.status;
            throw rateErr;
          }

          console.warn(`[Taima Auth] Refresh HTTP ${response.status}. Nouvelle tentative dans ${backoffDelay}ms...`);
          await new Promise((resolve) => setTimeout(resolve, backoffDelay));
          backoffDelay *= 2;
          continue;
        }

        // Autre statut HTTP
        const unhandledErr = new Error(`Erreur inattendue (${response.status})`);
        unhandledErr.status = response.status;
        throw unhandledErr;
      } catch (err) {
        // Erreur d'authentification terminale (401/403) : ne pas réessayer
        if (err.status === 401 || err.status === 403) {
          throw err;
        }

        // Erreur réseau (serveur inaccessible, offline)
        attempt++;
        if (attempt > maxRetries) {
          if (typeof window !== 'undefined' && window.CustomEvent) {
            window.dispatchEvent(
              new window.CustomEvent('taima:connection_unstable', {
                detail: { message: 'Connexion instable' },
              })
            );
          }
          throw err;
        }

        console.warn(`[Taima Auth] Erreur réseau refresh. Nouvelle tentative dans ${backoffDelay}ms...`);
        await new Promise((resolve) => setTimeout(resolve, backoffDelay));
        backoffDelay *= 2;
      }
    }
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

/**
 * Client HTTP de l'application avec intercepteur réactif 401
 */
export async function apiRequest(endpoint, options = {}) {
  const url = `${API_BASE}${endpoint}`;
  const headers = {
    ...options.headers,
  };

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const token = getStoredAccessToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const fetchOptions = {
    ...options,
    headers,
    credentials: 'include', // Transmet le cookie refresh_token si présent
  };

  if (options.body && !(options.body instanceof FormData) && typeof options.body === 'object') {
    fetchOptions.body = JSON.stringify(options.body);
  }

  let response;
  try {
    response = await fetch(url, fetchOptions);
  } catch (_err) {
    const error = new Error('Erreur de connexion au serveur.');
    error.isNetworkError = true;
    throw error;
  }

  // Intercepteur réactif sur 401 :
  // Jamais de refresh déclenché par un échec sur les routes /auth
  const isAuthEndpoint =
    endpoint.startsWith('/auth/login') ||
    endpoint.startsWith('/auth/register') ||
    endpoint.startsWith('/auth/refresh') ||
    endpoint.startsWith('/auth/logout');

  if (response.status === 401 && !isAuthEndpoint && !options._retry) {
    options._retry = true;
    try {
      // Attente du refresh partagé (1 seul refresh à la fois par onglet)
      const refreshResult = await performSilentRefresh();
      if (refreshResult?.accessToken) {
        headers['Authorization'] = `Bearer ${refreshResult.accessToken}`;
        return await apiRequest(endpoint, {
          ...options,
          headers,
          _retry: true,
        });
      }
    } catch (_refreshErr) {
      // Si le refresh échoue (401/403), performSilentRefresh a déjà nettoyé la session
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
