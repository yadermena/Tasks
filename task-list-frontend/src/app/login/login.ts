import { Component, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { setAuthToken } from '../auth';

const API_BASE = typeof window !== 'undefined' && window.location.hostname === 'localhost'
  ? 'http://localhost:5000'
  : 'https://tasks-2x63.onrender.com';

export interface User {
  _id: string;
  name: string;
  email: string;
  role: 'admin' | 'editor' | 'viewer';
  companies?: {
    _id: string;
    name: string;
  }[];
  canDelete?: boolean;
  canEditProfile?: boolean;
  canEditTask?: boolean;
  createdAt: string;
}

interface LoginResponse {
  token: string;
  user: User;
}

function isLoginResponse(value: unknown): value is LoginResponse {
  if (!value || typeof value !== 'object' || !('token' in value) || !('user' in value)) return false;
  const user = value.user;
  return typeof value.token === 'string'
    && value.token.length > 0
    && typeof user === 'object'
    && user !== null
    && '_id' in user
    && typeof user._id === 'string'
    && 'name' in user
    && typeof user.name === 'string'
    && 'email' in user
    && typeof user.email === 'string'
    && 'role' in user
    && (user.role === 'admin' || user.role === 'editor' || user.role === 'viewer');
}

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './login.html',
  styleUrls: ['./login.css']
})
export class LoginComponent {
  loginSuccess = output<User>();
  expectedUserId = input<string | null>(null);

  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly showPassword = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected updateField(field: 'email' | 'password', value: string) {
    if (this.error()) this.error.set(null);
    if (field === 'email') this.email.set(value);
    if (field === 'password') this.password.set(value);
  }

  protected async onSubmit(event: Event) {
    event.preventDefault();

    if (this.loading()) return;

    const emailVal = this.email().trim();
    const passwordVal = this.password();

    if (!emailVal || !passwordVal) {
      this.error.set('Por favor, ingresa tu correo y contraseña.');
      return;
    }

    this.loading.set(true);
    this.error.set(null);

    try {
      const response = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailVal, password: passwordVal })
      });

      if (!response.ok) {
        let errorMessage = 'Correo o contraseña incorrectos.';
        try {
          const errorData = await response.json();
          errorMessage = errorData.message || errorMessage;
        } catch {
          errorMessage = `Error del servidor (${response.status}).`;
        }
        throw new Error(errorMessage);
      }

      const result: unknown = await response.json();
      if (!isLoginResponse(result)) {
        throw new Error('El servidor conectado no entrega JWT. Despliega la versión actual del backend y configura JWT_SECRET.');
      }
      const user = result.user;
      if (this.expectedUserId() && user._id !== this.expectedUserId()) {
        throw new Error('Esta URL corresponde a otro usuario. Inicia sesión con la cuenta indicada.');
      }
      setAuthToken(result.token);
      this.loginSuccess.emit(user);
    } catch (err) {
      this.error.set(String(err).replace('Error: ', ''));
    } finally {
      this.loading.set(false);
    }
  }
}
