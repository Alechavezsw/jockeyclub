import { createElement, lazy } from 'react';
import { Route } from 'react-router-dom';
import { macroSandboxPath } from '../macroSandbox';

export const macroSandboxRoute = import.meta.env.DEV && import.meta.env.CONNECT_MACRO_TEST === true
  ? <Route path={macroSandboxPath} element={createElement(lazy(() => import('../../views/MacroSandboxView')))} />
  : null;
