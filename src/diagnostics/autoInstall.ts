// Side-effect import, first in index.ts, so the diagnostic hooks are in place before
// App and its screens are evaluated.
import { installDiagnostics } from './install';

installDiagnostics();
