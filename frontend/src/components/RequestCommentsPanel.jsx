import React, { useState, useEffect, useRef, useCallback } from 'react';
import { apiRequest } from '../services/api.js';
import { useSocket } from '../context/SocketContext.jsx';
import { Button } from './Button.jsx';

export function RequestCommentsPanel({
  requestId,
  userRole,
  isClosed = false,
  defaultOpen = false,
  title = 'Échanges & Commentaires',
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [comments, setComments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [text, setText] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const commentsEndRef = useRef(null);
  const { subscribe } = useSocket();

  const isInternalAllowed = ['agent', 'manager', 'admin'].includes((userRole || '').toLowerCase());
  const canPost = !isClosed || isInternalAllowed;

  const loadComments = useCallback(async () => {
    if (!requestId) return;
    try {
      setLoading(true);
      const data = await apiRequest(`/comments/requests/${requestId}`);
      setComments(data.comments || []);
    } catch (_err) {
      // Ignorer ou afficher silencieusement
    } finally {
      setLoading(false);
    }
  }, [requestId]);

  // Chargement initial quand le composant est monté ou ouvert
  useEffect(() => {
    loadComments();
  }, [loadComments]);

  // Écoute de l'événement temps réel 'comment:new'
  useEffect(() => {
    const unsubscribe = subscribe('comment:new', (payload) => {
      if (String(payload?.requestId) === String(requestId)) {
        loadComments();
        if (!isOpen) {
          setUnreadCount((prev) => prev + 1);
        }
      }
    });

    return () => unsubscribe();
  }, [subscribe, requestId, isOpen, loadComments]);

  // Scroll en bas quand la liste se met à jour et que le panneau est ouvert
  useEffect(() => {
    if (isOpen && commentsEndRef.current) {
      commentsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [comments, isOpen]);

  const handleToggle = () => {
    const nextState = !isOpen;
    setIsOpen(nextState);
    if (nextState) {
      setUnreadCount(0);
      loadComments();
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!text.trim() || submitting) return;

    if (text.length > 2000) {
      setErrorMsg('Le commentaire ne doit pas dépasser 2000 caractères.');
      return;
    }

    try {
      setSubmitting(true);
      setErrorMsg('');
      await apiRequest(`/comments/requests/${requestId}`, {
        method: 'POST',
        body: {
          content: text.trim(),
          visibility: isInternal ? 'INTERNAL' : 'EXTERNAL',
          parentId: replyTo?.id || null,
        },
      });

      setText('');
      setReplyTo(null);
      setIsInternal(false);
      await loadComments();
    } catch (err) {
      setErrorMsg(err.message || 'Impossible d\'envoyer le commentaire.');
    } finally {
      setSubmitting(false);
    }
  };

  const getRoleBadge = (role) => {
    const r = (role || '').toLowerCase();
    switch (r) {
      case 'vendor':
        return <span className="badge badge-secondary text-xs">Fournisseur</span>;
      case 'requester':
        return <span className="badge badge-info text-xs">Demandeur</span>;
      case 'agent':
        return <span className="badge badge-primary text-xs">Agent Master Data</span>;
      case 'manager':
        return <span className="badge badge-success text-xs">Manager</span>;
      case 'admin':
        return <span className="badge badge-dark text-xs">Admin</span>;
      default:
        return <span className="badge badge-secondary text-xs">{role}</span>;
    }
  };

  return (
    <div className="comments-panel">
      <div className="comments-panel-header" onClick={handleToggle}>
        <div className="flex items-center gap-3">
          <span className="text-base font-bold text-slate-800">💬 {title}</span>
          <span className="text-xs text-slate-500">
            ({comments.length} message{comments.length > 1 ? 's' : ''})
          </span>
          {unreadCount > 0 && (
            <span className="badge badge-danger text-xs animate-pulse">
              {unreadCount} nouveau{unreadCount > 1 ? 'x' : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-slate-400">
          <span className="text-sm">{isOpen ? 'Réduire ▲' : 'Déplier ▼'}</span>
        </div>
      </div>

      {isOpen && (
        <div className="comments-body">
          {loading && comments.length === 0 ? (
            <div className="text-center py-6 text-slate-400 text-sm">
              Chargement des messages...
            </div>
          ) : comments.length === 0 ? (
            <div className="text-center py-6 text-slate-400 text-sm">
              Aucun message pour le moment. Utilisez le formulaire ci-dessous pour démarrer l'échange.
            </div>
          ) : (
            <div className="comments-list">
              {comments.map((c) => {
                const isInternalNote = c.visibility === 'INTERNAL';
                const createdDate = new Date(c.created_at).toLocaleString('fr-FR', {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                });

                return (
                  <div
                    key={c.id}
                    className={`comment-bubble ${isInternalNote ? 'internal' : ''}`}
                  >
                    <div className="comment-bubble-header">
                      <div className="flex items-center gap-2">
                        <strong className="text-slate-800 font-semibold">{c.author_name}</strong>
                        {getRoleBadge(c.author_role)}
                        {isInternalNote && (
                          <span className="badge badge-warning text-xs font-semibold">
                            🔒 Note interne TUI (confidentiel)
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-slate-400">{createdDate}</span>
                    </div>

                    {c.parent_author_name && (
                      <div className="text-xs text-slate-500 italic mb-2 pl-2 border-l-2 border-slate-300">
                        En réponse à {c.parent_author_name} : « {c.parent_content?.slice(0, 80)}... »
                      </div>
                    )}

                    <div className="comment-content text-slate-700">{c.content}</div>

                    {canPost && (
                      <div className="mt-2 text-right">
                        <button
                          type="button"
                          className="text-xs text-primary-600 hover:underline bg-transparent border-0 p-0 cursor-pointer"
                          onClick={() => {
                            setReplyTo(c);
                            if (isInternalNote && isInternalAllowed) {
                              setIsInternal(true);
                            }
                          }}
                        >
                          ↩ Répondre
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={commentsEndRef} />
            </div>
          )}

          {canPost ? (
            <form onSubmit={handleSubmit} className="comment-form">
              {replyTo && (
                <div className="flex items-center justify-between text-xs bg-slate-100 p-2 rounded text-slate-700">
                  <span>
                    Réponse à <strong>{replyTo.author_name}</strong> : « {replyTo.content.slice(0, 60)}... »
                  </span>
                  <button
                    type="button"
                    className="text-slate-400 hover:text-slate-700 text-xs cursor-pointer bg-transparent border-0"
                    onClick={() => setReplyTo(null)}
                  >
                    ✕ Annuler
                  </button>
                </div>
              )}

              {errorMsg && (
                <div className="text-xs text-red-600 font-medium">{errorMsg}</div>
              )}

              <textarea
                className="comment-textarea"
                placeholder={
                  isInternal
                    ? 'Rédiger une note interne (visible uniquement par les agents et managers)...'
                    : 'Rédiger un message à destination des équipes TUI...'
                }
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={2000}
                rows={3}
                required
              />

              <div className="flex items-center justify-between mt-2 flex-wrap gap-2">
                <div className="flex items-center gap-4">
                  {isInternalAllowed && (
                    <label className="flex items-center gap-2 text-xs font-semibold text-amber-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isInternal}
                        onChange={(e) => setIsInternal(e.target.checked)}
                      />
                      Note interne (invisible pour le fournisseur et le demandeur)
                    </label>
                  )}
                  <span className="text-xs text-slate-400">
                    {text.length} / 2000 caractères
                  </span>
                </div>

                <Button
                  type="submit"
                  size="sm"
                  variant={isInternal ? 'warning' : 'primary'}
                  disabled={submitting || !text.trim()}
                >
                  {submitting ? 'Envoi...' : isInternal ? 'Enregistrer la note interne' : 'Envoyer le message'}
                </Button>
              </div>
            </form>
          ) : (
            <div className="text-xs text-slate-400 italic text-center py-2 border-t border-slate-100">
              Le dossier est clos. Les commentaires sont désactivés.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
