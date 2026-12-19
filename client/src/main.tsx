// First the language (its dictionary has to be there before any screen builds its labels), then the app itself.
import { initI18n } from './lib/i18n';

initI18n().catch(() => null).then(() => import('./boot'));
