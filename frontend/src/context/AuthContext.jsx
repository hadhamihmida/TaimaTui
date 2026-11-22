import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import {
  apiRequest,
  performSilentRefresh,
  saveSession,
  clearSession,
  getStoredAccessToken,
  getStoredRefreshToken,
  getStoredUser,
  getStoredTokenExp,
  parseJwtExp,
} from '../services/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isConnectionUnstable, setIsConnectionUnstable] = useState(false);
  const proactiveTimerRef = useRef(null);

  /**
   * Planifie le rafraîchissement proactif du token
   * Environ 60s avant l'expiration (ou ~67% du temps si durée courte/test de 30s)
   */
  const scheduleProactiveTimer = useCallback((exp, expiresIn) => {
    if (proactiveTimerRef.current) {
      clearTimeout(proactiveTimerRef.current);
      proactiveTimerRef.current = null;
    }

    const now = Date.now();
    let expTimeMs;
    if (exp) {
      expTimeMs = exp * 1000;
    } else if (expiresIn) {
      expTimeMs = now + expiresIn * 1000;
    } else {
      const token = getStoredAccessToken();
      const parsedExp = parseJwtExp(token);
      expTimeMs = parsedExp ? parsedExp * 1000 : now + 15 * 60 * 1000;
    }

    const timeUntilExpMs = expTimeMs - now;

    // Calcul du délai avant rafraîchissement :
    // - Si le token dure plus de 90 secondes : rafraîchir 60 secondes avant l'expiration
    // - Si la durée est courte (ex: 30s pour test) : rafraîchir à environ 67% (soit ~20s après le login)
    let delayMs;
    if (timeUntilExpMs > 90000) {
      delayMs = timeUntilExpMs - 60000;
    } else {
      delayMs = Math.max(1000, Math.floor(timeUntilExpMs * 0.67));
    }

    proactiveTimerRef.current = setTimeout(async () => {
      try {
        const result = await performSilentRefresh();
        if (result?.exp || result?.expiresIn) {
          scheduleProactiveTimer(result.exp, result.expiresIn);
        }
      } catch (_err) {
        // Erreur gérée par performSilentRefresh (retry exponentiel ou expiration propre)
      }
    }, delayMs);
  }, []);

  // Vérification de la session au démarrage
  useEffect(() => {
    async function checkSession() {
      const storedUser = getStoredUser();
      const storedToken = getStoredAccessToken();
      const storedRefreshToken = getStoredRefreshToken();

      if (storedUser && (storedToken || storedRefreshToken)) {
        setUser(storedUser);
        const exp = getStoredTokenExp() || parseJwtExp(storedToken);
        const nowSec = Math.floor(Date.now() / 1000);

        // Si le token expire dans moins de 2 minutes ou est déjà expiré, rafraîchir d'emblée
        if (!exp || exp - nowSec <= 120) {
          try {
            const refreshData = await performSilentRefresh();
            if (refreshData?.user) setUser(refreshData.user);
            scheduleProactiveTimer(refreshData?.exp, refreshData?.expiresIn);
          } catch (_err) {
            setUser(null);
          }
        } else {
          // Token encore valide : planifier le rafraîchissement proactif
          scheduleProactiveTimer(exp);
        }
      } else {
        // Tentative de récupération via cookie s'il existe
        try {
          const refreshData = await performSilentRefresh();
          if (refreshData?.user) {
            setUser(refreshData.user);
            scheduleProactiveTimer(refreshData.exp, refreshData.expiresIn);
          }
        } catch (_err) {
          setUser(null);
        }
      }
      setLoading(false);
    }

    checkSession();

    return () => {
      if (proactiveTimerRef.current) {
        clearTimeout(proactiveTimerRef.current);
      }
    };
  }, [scheduleProactiveTimer]);

  // Événements d'activation de l'onglet : visibilitychange et focus
  // Si le token expire dans moins de 2 minutes ou est déjà expiré, rafraîchir immédiatement
  useEffect(() => {
    const checkAndRefreshOnActive = async () => {
      const refreshToken = getStoredRefreshToken();
      if (!refreshToken) return;

      const exp = getStoredTokenExp() || parseJwtExp(getStoredAccessToken());
      if (!exp) return;

      const remainingSec = exp - Math.floor(Date.now() / 1000);
      if (remainingSec <= 120) {
        try {
          const refreshData = await performSilentRefresh();
          if (refreshData?.user) setUser(refreshData.user);
          scheduleProactiveTimer(refreshData?.exp, refreshData?.expiresIn);
        } catch (_err) {
          // Ignorer
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkAndRefreshOnActive();
      }
    };

    window.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', checkAndRefreshOnActive);

    return () => {
      window.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', checkAndRefreshOnActive);
    };
  }, [scheduleProactiveTimer]);

  // Écoute des événements applicatifs globaux
  useEffect(() => {
    const handleTokenRefreshed = (e) => {
      setIsConnectionUnstable(false);
      if (e.detail?.user) {
        setUser(e.detail.user);
      }
      scheduleProactiveTimer(e.detail?.exp, e.detail?.expiresIn);
    };

    const handleSessionExpired = () => {
      if (proactiveTimerRef.current) {
        clearTimeout(proactiveTimerRef.current);
        proactiveTimerRef.current = null;
      }
      setUser(null);
    };

    const handleConnectionUnstable = () => {
      setIsConnectionUnstable(true);
    };

    window.addEventListener('taima:token_refreshed', handleTokenRefreshed);
    window.addEventListener('taima:session_expired', handleSessionExpired);
    window.addEventListener('taima:connection_unstable', handleConnectionUnstable);

    return () => {
      window.removeEventListener('taima:token_refreshed', handleTokenRefreshed);
      window.removeEventListener('taima:session_expired', handleSessionExpired);
      window.removeEventListener('taima:connection_unstable', handleConnectionUnstable);
    };
  }, [scheduleProactiveTimer]);

  const login = async (email, password) => {
    const data = await apiRequest('/auth/login', {
      method: 'POST',
      body: { email, password },
    });

    saveSession({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      exp: data.exp,
      expiresIn: data.expiresIn,
    });

    setUser(data.user);
    scheduleProactiveTimer(data.exp, data.expiresIn);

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

    return data.user;
  };

  const register = async (payload) => {
    return apiRequest('/auth/register', {
      method: 'POST',
      body: payload,
    });
  };

  const logout = async () => {
    if (proactiveTimerRef.current) {
      clearTimeout(proactiveTimerRef.current);
      proactiveTimerRef.current = null;
    }

    const refreshToken = getStoredRefreshToken();

    try {
      await apiRequest('/auth/logout', {
        method: 'POST',
        body: { refreshToken },
      });
    } catch (_err) {
      // Idempotent : ignorer l'erreur
    }

    // Nettoyage local strict de CET onglet (pas de broadcast vers d'autres onglets)
    clearSession();
    setUser(null);
  };

  const refreshMe = async () => {
    try {
      const data = await apiRequest('/auth/me');
      setUser(data.user);
      return data.user;
    } catch (_err) {
      return null;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        loading,
        isConnectionUnstable,
        login,
        register,
        logout,
        refreshMe,
        scheduleProactiveTimer,
        isAuthenticated: !!user,
      }}
    >
      {isConnectionUnstable && (
        <div
          role="alert"
          style={{
            backgroundColor: '#fff3cd',
            color: '#856404',
            padding: '8px 16px',
            textAlign: 'center',
            fontSize: '13px',
            borderBottom: '1px solid #ffeeba',
            position: 'sticky',
            top: 0,
            zIndex: 9999,
          }}
        >
          ⚠️ Connexion instable — Récupération automatique en cours...
        </div>
      )}
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
