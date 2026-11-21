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

  // Gestion de la déconnexion synchronisée multi-onglets
  useEffect(() => {
    let broadcastChannel = null;
    try {
      if (typeof window !== 'undefined' && window.BroadcastChannel) {
        broadcastChannel = new BroadcastChannel('taima_sync_channel');
        broadcastChannel.onmessage = (event) => {
          if (event.data?.type === 'LOGOUT') {
            logout();
          }
        };
      }
    } catch (_err) {
      // Ignorer si indisponible
    }

    const handleStorage = (e) => {
      if (e.key === 'taima_logout_sync' && e.newValue) {
        logout();
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      if (broadcastChannel) broadcastChannel.close();
      window.removeEventListener('storage', handleStorage);
    };
  }, [logout]);

  // Initialisation et gestion de la connexion Socket.IO
  useEffect(() => {
    if (!user) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setIsConnected(false);
      return;
    }

    const token = getAccessToken();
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

    // Événements d'administration / sécurité
    socket.on('auth:revoked', (_payload) => {
      // Compte désactivé ou session révoquée immédiatement
      try {
        if (typeof window !== 'undefined' && window.BroadcastChannel) {
          const bc = new BroadcastChannel('taima_sync_channel');
          bc.postMessage({ type: 'LOGOUT' });
          bc.close();
        }
        localStorage.setItem('taima_logout_sync', Date.now().toString());
      } catch (_e) {}
      logout();
    });

    socket.on('auth:updated', async (_payload) => {
      // Rôle ou périmètre mis à jour en direct par l'administrateur
      await refreshMe();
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
        window.dispatchEvent(new CustomEvent('taima:realtime', { detail: eventObj }));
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
      window.dispatchEvent(new CustomEvent('taima:fallback_refresh', { detail: { reason: 'disconnected_poll' } }));
    }, 30000);

    return () => clearInterval(interval);
  }, [user, isConnected]);

  // Rechargement au retour sur l'onglet (visibilitychange / focus)
  useEffect(() => {
    if (!user) return;

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        window.dispatchEvent(new CustomEvent('taima:tab_focus_refresh', { detail: { reason: 'tab_visible' } }));
      }
    };

    const handleFocus = () => {
      window.dispatchEvent(new CustomEvent('taima:tab_focus_refresh', { detail: { reason: 'window_focus' } }));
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
