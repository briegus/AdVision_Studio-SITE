import { Component, type ReactNode } from "react";
import { ta } from "@/lib/adminI18n";

/**
 * Garde-fou d'UN onglet de l'administration : si cet onglet plante (réponse inattendue du serveur…), seul son contenu est remplacé
 * par ce message — la barre d'onglets et la déconnexion restent utilisables (avant, tout l'admin était remplacé par un écran d'erreur).
 */
export default class TabBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    console.error("[Admin]", error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="liquid-glass liquid-glass--vision rounded-2xl p-6 max-w-xl">
        <h2 className="font-heading italic text-2xl text-white leading-none">{ta("Cet onglet n'a pas pu s'afficher")}</h2>
        <p className="mt-3 text-sm text-white/60 font-body font-light">{ta("Les autres onglets restent utilisables. Cause technique :")}</p>
        <p className="mt-2 text-xs text-amber-200/80 font-mono break-words">{error.message}</p>
        <button
          type="button"
          onClick={() => this.setState({ error: null })}
          className="mt-4 bg-white text-black rounded-full px-5 py-2 text-sm font-medium font-body hover:bg-white/90 transition-colors"
        >
          {ta("Réessayer")}
        </button>
      </div>
    );
  }
}
