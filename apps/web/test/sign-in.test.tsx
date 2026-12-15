// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignIn } from '../app/sign-in';
import { apiError, stubApi } from './fake-api';

const reload = vi.fn();

beforeEach(() => {
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, search: '', reload });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const password = () => screen.getByLabelText('Password') as HTMLInputElement;

async function submit(button: string) {
  await userEvent.type(screen.getByLabelText('Email'), 'ann@example.com');
  await userEvent.type(password(), 'correct horse');
  await userEvent.click(screen.getByRole('button', { name: button }));
}

describe('SignIn', () => {
  it('offers GitHub and an email and password form', () => {
    render(<SignIn />);
    const github = screen.getByRole('link', { name: 'Sign in with GitHub' });
    expect(github.getAttribute('href')).toBe('/api/auth/github');
    expect((screen.getByLabelText('Email') as HTMLInputElement).type).toBe('email');
    expect(password().type).toBe('password');
    expect(password().minLength).toBe(8);
    expect(password().getAttribute('autocomplete')).toBe('current-password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('switches to creating an account', async () => {
    render(<SignIn />);
    await userEvent.click(screen.getByRole('button', { name: 'Create one' }));
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(password().getAttribute('autocomplete')).toBe('new-password');
  });

  it('shows wrong credentials inline without reloading', async () => {
    stubApi({ 'POST /api/auth/login': () => apiError(401, 'unauthorized') });
    render(<SignIn />);
    await submit('Sign in');
    expect((await screen.findByRole('alert')).textContent).toBe('Email or password is incorrect.');
    expect(reload).not.toHaveBeenCalled();
  });

  it('says a taken email cannot be used when creating an account', async () => {
    stubApi({ 'POST /api/auth/signup': () => apiError(409, 'conflict') });
    render(<SignIn />);
    await userEvent.click(screen.getByRole('button', { name: 'Create one' }));
    await submit('Create account');
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That email can't be used. Try signing in.",
    );
  });

  it('shows the generic text for other failures', async () => {
    stubApi({ 'POST /api/auth/login': () => apiError(400, 'validation') });
    render(<SignIn />);
    await submit('Sign in');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'That request was not valid. Check your input and try again.',
    );
  });

  it('does not blame the credentials for a forbidden request', async () => {
    stubApi({ 'POST /api/auth/login': () => apiError(403, 'unauthorized') });
    render(<SignIn />);
    await submit('Sign in');
    expect((await screen.findByRole('alert')).textContent).not.toBe(
      'Email or password is incorrect.',
    );
  });

  it('disables the button while the request is pending', async () => {
    stubApi({ 'POST /api/auth/login': () => new Promise<Response>(() => undefined) });
    render(<SignIn />);
    await submit('Sign in');
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('reloads into the app once signed in', async () => {
    const { fetchMock } = stubApi({
      'POST /api/auth/login': () => new Response(null, { status: 204 }),
    });
    render(<SignIn />);
    await submit('Sign in');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ email: 'ann@example.com', password: 'correct horse' }),
    );
  });
});
