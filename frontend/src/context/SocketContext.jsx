import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext.jsx';
import { getAccessToken } from '../services/api.js';

const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const { user, logout, refreshMe } = useAuth();
  const [isConnected, setIsConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState(null);
  const socketRef = useRef(null);
  const listenersRef = useRef(new Map());

  // Mise à jour propre du token Socket.IO après chaque refresh silencieux
  useEffect(() => {
    const handleTokenRefreshed = (e) => {
      const newToken = e.detail?.accessToken;
      if (socketRef.current && newToken) {
        socketRef.current.auth = { token: newToken };
        // Si le socket avait été déconnecté (ex: token expiré), reconnexion avec le nouveau token
        if (!socketRef.current.connected) {
          socketRef.current.connect();
        }
      }
    };

    window.addEventListener('taima:token_refreshed', handleTokenRefreshed);
    return () => {
      window.removeEventListener('taima:token_refreshed', handleTokenRefreshed);
    };
  }, []);

  // Initialisation et gestion de la connexion Socket.IO
  // Démarre uniquement si l'utilisateur est authentifié avec cleanup propre
  useEffect(() => {
    const token = getAccessToken();
    if (!user || !token) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setIsConnected(false);
      return;
    }

    const socket = io({
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: { token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
    });

    socket.on('disconnect', (_reason) => {
      setIsConnected(false);
    });

    socket.on('connect_error', (_err) => {
      setIsConnected(false);
    });

    // Événements d'administration / sécurité : déconnexion de CET onglet sans broadcast multi-onglets
    socket.on('auth:revoked', (payload) => {
      if (!payload?.userId || payload.userId === user?.id) {
        logout();
      }
    });

    socket.on('auth:updated', async (payload) => {
      if (!payload?.userId || payload.userId === user?.id) {
        await refreshMe();
      }
    });

    // Interception générique des événements applicatifs temps réel
    const appEvents = [
      'request:submitted',
      'request:status_changed',
      'request:updated',
      'request:approved',
      'request:rejected',
      'request:missing_info',
      'invitation:new',
      'invitation:accepted',
      'comment:new',
      'document:analyzed',
      'admin:account_updated',
    ];

    appEvents.forEach((eventName) => {
      socket.on(eventName, (payload) => {
        const eventObj = { event: eventName, data: payload, timestamp: Date.now() };
        setLastEvent(eventObj);

        // Notifier les abonnés spécifiques
        const cbs = listenersRef.current.get(eventName);
        if (cbs) {
          cbs.forEach((cb) => {
            try {
              cb(payload);
            } catch (err) {
              console.error(`Erreur callback temps réel [${eventName}]:`, err);
            }
          });
        }

        // Émettre un événement DOM global pour les composants découplés
        if (typeof window !== 'undefined' && window.CustomEvent) {
          window.dispatchEvent(new window.CustomEvent('taima:realtime', { detail: eventObj }));
        }
      });
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      setIsConnected(false);
    };
  }, [user, logout, refreshMe]);

  // Fallback : rafraîchissement automatique toutes les 30s si socket coupé
  useEffect(() => {
    if (!user || isConnected) return;

    const interval = setInterval(() => {
      if (typeof window !== 'undefined' && window.CustomEvent) {
        window.dispatchEvent(new window.CustomEvent('taima:fallback_refresh', { detail: { reason: 'disconnected_poll' } }));
      }
    }, 30000);

    return () => clearInterval(interval);
  }, [user, isConnected]);

  // Rechargement au retour sur l'onglet (visibilitychange / focus)
  useEffect(() => {
    if (!user) return;

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && typeof window !== 'undefined' && window.CustomEvent) {
        window.dispatchEvent(new window.CustomEvent('taima:tab_focus_refresh', { detail: { reason: 'tab_visible' } }));
      }
    };

    const handleFocus = () => {
      if (typeof window !== 'undefined' && window.CustomEvent) {
        window.dispatchEvent(new window.CustomEvent('taima:tab_focus_refresh', { detail: { reason: 'window_focus' } }));
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [user]);

  // Méthode d'abonnement pour les composants
  const subscribe = useCallback((events, callback) => {
    const eventList = Array.isArray(events) ? events : [events];

    eventList.forEach((ev) => {
      if (!listenersRef.current.has(ev)) {
        listenersRef.current.set(ev, new Set());
      }
      listenersRef.current.get(ev).add(callback);
    });

    return () => {
      eventList.forEach((ev) => {
        const cbs = listenersRef.current.get(ev);
        if (cbs) {
          cbs.delete(callback);
          if (cbs.size === 0) {
            listenersRef.current.delete(ev);
          }
        }
      });
    };
  }, []);

  return (
    <SocketContext.Provider
      value={{
        socket: socketRef.current,
        isConnected,
        lastEvent,
        subscribe,
      }}
    >
      {children}
    </SocketContext.Provider>
  );
}

export function useSocket() {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return context;
}
