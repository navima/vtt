import { mount } from 'svelte';

// Each page loads only what it needs; the sandbox in particular is for development.
const { pathname } = location;
const page = pathname === '/sandbox' ? import('./Sandbox.svelte') : pathname.startsWith('/c/') ? import('./Session.svelte') : import('./Welcome.svelte');
page.then(({ default: component }) => mount(component, { target: document.getElementById('app')! }));
