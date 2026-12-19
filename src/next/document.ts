/**
 * The token scope and the shared primitives' styles. index.html puts `nx` on
 * <html> before the first paint, on every page. Screens import this after
 * their own stylesheets: ui.css wins the ties.
 */
import './styles/tokens.css'
import './styles/ui.css'
