import { Component, computed, signal, Inject, PLATFORM_ID, OnDestroy } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { SwPush } from '@angular/service-worker';
import { ActivatedRoute, Router } from '@angular/router';
import { LoginComponent } from './login/login';
import { apiFetch, AUTH_EXPIRED_EVENT, clearAuthToken, getAuthToken, setAuthToken } from './auth';

const API_BASE = typeof window !== 'undefined' && window.location.hostname === 'localhost'
  ? 'http://localhost:5000' 
  : 'https://tasks-2x63.onrender.com';
const SHOW_BACK_BUTTON_KEY = 'task-list-show-back-button';
const BACK_BUTTON_POSITION_KEY = 'task-list-back-button-position';

type UserRole = 'admin' | 'editor' | 'viewer';

interface User {
  _id: string;
  name: string;
  email: string;
  role: UserRole;
  password?: string;
  companies?: {
    _id: string;
    name: string;
  }[];
  canDelete?: boolean;
  canEditProfile?: boolean;
  canEditTask?: boolean;
  canSetExecuting?: boolean;
  canSetCompleted?: boolean;
  canRestoreTask?: boolean;
  createdAt: string;
  lastActiveAt?: string | null;
  isOnline?: boolean;
}

interface Empresa {
  _id: string;
  name: string;
  rubro: string;
  assignedUser?: string | null;
  createdAt: string;
}

interface Task {
  _id: string;
  name: string;
  status: 'completada' | 'ejecutando' | 'acumulada';
  completed: boolean;
  isDeleted: boolean;
  createdAt: string;
  timerMinutes?: number | null;
  timerEndsAt?: string | null;
  userId: {
    _id: string;
    name: string;
  };
}

interface CalendarEvent {
  id: string;
  date: string;
  title: string;
}

interface CalendarDay {
  date: string;
  day: number;
  isCurrentMonth: boolean;
  isToday: boolean;
}

interface AppNotification {
  _id: string;
  title: string;
  message: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

type AdminView = 'tasks' | 'users' | 'empresas' | 'configuraciones';

interface NavigationSnapshot {
  adminView: AdminView;
  scrollY: number;
  sidebarOpen: boolean;
  calendarOpen: boolean;
  taskListNumbered: boolean;
  taskListOrder: 'asc' | 'desc';
  taskFormVisible: boolean;
  taskForm: { name: string; status: Task['status']; userId: string; timerDays: number | null; timerHours: number | null; timerMinutes: number | null };
  editingTask: Task | null;
  userFormVisible: boolean;
  userForm: { name: string; email: string; role: UserRole; password: string; companyIds: string[] };
  editingId: string | null;
  editingUser: User | null;
  previousAdminView: AdminView | null;
  empresaFormVisible: boolean;
  empresaForm: { name: string; rubro: string };
  editingEmpresaId: string | null;
  selectedEmpresa: Empresa | null;
  profileMenuOpen: boolean;
  notificationMenuOpen: boolean;
  loginModalUser: User | null;
  permissionsModalUser: User | null;
  companyDropdownOpen: boolean;
  userFilterDropdownOpen: boolean;
  usersDropdownOpen: boolean;
  userSearchOpen: boolean;
  userQuery: string;
  userFilterStatus: 'all' | 'admin' | 'editor' | 'viewer';
  usersPage: number;
  usersPageSize: number;
  filterStatus: 'all' | Task['status'] | 'eliminadas';
  selectedTaskUserId: string | 'all';
  taskQuery: string;
  taskUserSearch: string;
  empresaQuery: string;
  calendarMonth: Date;
  calendarEventDate: string;
  calendarEventTitle: string;
  error: string | null;
  showPassword: boolean;
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, LoginComponent],
  templateUrl: './app.html',
  styleUrls: ['./app.css']
})
export class App implements OnDestroy {
  protected readonly title = signal('Dashboard de usuarios');
  protected readonly users = signal<User[]>([]);
  protected readonly query = signal('');
  protected readonly isUserSearchOpen = signal(false);
  protected readonly isUsersDropdownOpen = signal(false);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly isSidebarOpen = signal(false);
  protected readonly form = signal({ name: '', email: '', role: 'viewer' as UserRole, password: '', companyIds: [] as string[]});
  protected readonly isUserFormVisible = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly editingId = signal<string | null>(null);
  protected readonly editingUser = signal<User | null>(null);
  protected readonly permissionsModalUser = signal<User | null>(null);
  protected readonly adminView = signal<AdminView>('users');
  // Signals for admin login modal
  protected readonly loginModalUser = signal<User | null>(null);
  protected readonly passwordInput = signal('');
  protected readonly loginError = signal<string | null>(null);
  protected readonly previousAdminView = signal<AdminView | null>(null);
  private readonly navigationHistory = signal<NavigationSnapshot[]>([]);
  protected readonly isProfileMenuOpen = signal(false);
  protected readonly selectedEmpresa = signal<Empresa | null>(null);
  protected readonly sharedLoginUserId = signal<string | null>(null);

  // Signals for companies
  protected readonly empresas = signal<Empresa[]>([]);
  protected readonly empresaForm = signal({ name: '', rubro: '' });
  protected readonly editingEmpresaId = signal<string | null>(null);
  protected readonly isEmpresaFormVisible = signal(false);
  protected readonly isCompanyDropdownOpen = signal(false);
  protected readonly isUserFilterDropdownOpen = signal(false);
  protected readonly empresaQuery = signal('');

  protected readonly realUser = signal<User | null>(null);
  // Signals for the "logged-in" user and their tasks
  protected readonly currentUser = signal<User | null>(null);
  protected readonly isCalendarOpen = signal(false);
  protected readonly tasks = signal<Task[]>([]); // All tasks for the current user/admin
  protected readonly editingTask = signal<Task | null>(null); // Task being edited
  protected readonly isTaskFormVisible = signal(false); // Visibility of the task form
  protected readonly taskLoading = signal(false);
  protected readonly newTaskName = signal('');
  protected readonly taskQuery = signal('');
  protected readonly selectedTaskUserId = signal<string | 'all'>('all');
  protected readonly taskUserSearch = signal('');
  protected readonly isTaskListNumbered = signal(false);
  protected readonly taskListOrder = signal<'asc' | 'desc'>('asc');
  protected readonly taskStatuses: readonly Task['status'][] = ['ejecutando', 'completada', 'acumulada'];
  protected readonly openTaskStatusMenuId = signal<string | null>(null);
  protected readonly showBackButton = signal(true);
  protected readonly backButtonPosition = signal<{ left: number; top: number } | null>(null);
  private backButtonDragStart: { pointerId: number; pointerX: number; pointerY: number; left: number; top: number } | null = null;
  private backButtonWasDragged = false;

  protected readonly tasksForSummary = computed(() => {
    const allTasks = this.tasks();
    const selectedUserId = this.selectedTaskUserId();

    if (this.currentUser()?.role === 'admin' && selectedUserId !== 'all') {
      return allTasks.filter(task => task.userId?._id === selectedUserId);
    }
    return allTasks;
  });

  protected readonly completedTasksCount = computed(() => this.tasksForSummary().filter(t => t.status === 'completada').length);
  protected readonly runningTasksCount = computed(() => this.tasksForSummary().filter(t => t.status === 'ejecutando' && !t.isDeleted).length);
  protected readonly accumulatedTasksCount = computed(() => this.tasksForSummary().filter(t => t.status === 'acumulada' && !t.isDeleted).length);
  protected readonly totalTasksCount = computed(() => this.tasksForSummary().length);
  protected readonly currentFilterStatus = signal<'all' | Task['status'] | 'eliminadas'>('all');
  protected readonly taskForm = signal({
    name: '',
    status: 'ejecutando' as Task['status'],
    userId: '',
    timerDays: null as number | null,
    timerHours: null as number | null,
    timerMinutes: null as number | null
  });
  protected readonly deletedTasksCount = computed(() => this.tasksForSummary().filter(t => t.isDeleted).length);

  protected getUserInitials(user: User): string {
    if (!user?.name) return '';
    const parts = user.name.trim().split(' ').filter(p => p);
    if (parts.length > 1 && parts[parts.length - 1]) {
      return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
    }
    return parts[0]?.charAt(0).toUpperCase() ?? '';
  }

  protected readonly avatarColors = computed(() => {
    const users = this.users();
    const initialsCount = new Map<string, number>();
    for (const user of users) {
      const initials = this.getUserInitials(user);
      if (initials) {
        initialsCount.set(initials, (initialsCount.get(initials) || 0) + 1);
      }
    }

    const userColors = new Map<string, { background: string; text: string }>();
    const colors = [
      { background: '#e0e7ff', text: '#3730a3' }, // Default: indigo
      { background: '#d1fae5', text: '#065f46' }, // green
      { background: '#fef3c7', text: '#92400e' }, // amber
      { background: '#fee2e2', text: '#991b1b' }, // red
      { background: '#e0f2fe', text: '#075985' }, // sky
      { background: '#fce7f3', text: '#9d174d' }, // pink
      { background: '#e5e7eb', text: '#1f2937' }, // gray
    ];

    for (const user of users) {
      const initials = this.getUserInitials(user);
      if (initials && initialsCount.get(initials)! > 1) {
        const charCodeSum = initials.split('').reduce((sum, char) => sum + char.charCodeAt(0), 0);
        const colorIndex = (charCodeSum % (colors.length - 1)) + 1;
        userColors.set(user._id, colors[colorIndex]);
      } else {
        userColors.set(user._id, colors[0]);
      }
    }
    return userColors;
  });

  protected readonly selectedCompaniesText = computed(() => {
    const selectedIds = this.form().companyIds;
    if (selectedIds.length === 0) {
      return 'Seleccionar empresas';
    }
    const allEmpresas = this.empresas();
    if (allEmpresas.length === 0) return 'Cargando...';

    const selectedNames = allEmpresas
      .filter(e => selectedIds.includes(e._id))
      .map(e => e.name);

    if (selectedNames.length > 2) {
      return `${selectedNames.slice(0, 2).join(', ')} y ${selectedNames.length - 2} más`;
    }
    return selectedNames.join(', ');
  });

  protected readonly selectedTaskUserName = computed(() => {
    const selectedId = this.selectedTaskUserId();
    if (selectedId === 'all') {
      return 'Todos los usuarios';
    }
    const user = this.users().find(u => u._id === selectedId);
    return user?.name ?? 'Todos los usuarios';
  });

  protected readonly filteredTaskUsers = computed(() => {
    const term = this.taskUserSearch().trim().toLowerCase();
    if (!term) return this.users();
    return this.users().filter(user => user.name.toLowerCase().includes(term));
  });

  protected readonly currentUserInitials = computed(() => {
    const user = this.currentUser();
    if (!user) return '';
    return this.getUserInitials(user);
  });

  protected readonly filteredUsers = computed(() => {
    const term = this.query().trim().toLowerCase();
    const filter = this.userFilterStatus();
    
    let baseUsers = this.users();

    if (filter === 'editor') {
      baseUsers = baseUsers.filter(u => u.role === 'editor');
    } else if (filter === 'viewer') {
      baseUsers = baseUsers.filter(u => u.role === 'viewer');
    }
    
    if (filter === 'admin') {
      return [];
    }
    
    if (!term) {
      return baseUsers;
    } 

    return baseUsers.filter((user) => {
      return `${user.name} ${user.email} ${user.role}`.toLowerCase().includes(term);
    });
  });

  protected readonly filteredAdminUsers = computed(() => {
    const term = this.query().trim().toLowerCase();
    const filter = this.userFilterStatus();
    
    let adminUsers = this.users().filter(user => user.role === 'admin');
    
    if (filter === 'editor' || filter === 'viewer') {
      return [];
    }

    if (!term) {
      return adminUsers;
    }
    return adminUsers.filter((user) => {
      return `${user.name} ${user.email}`.toLowerCase().includes(term);
    });
  });

  protected readonly dashboardUsers = computed(() => this.userFilterStatus() === 'admin' ? this.filteredAdminUsers() : this.filteredUsers());
  protected readonly usersForNameDropdown = computed(() => this.dashboardUsers());
  protected readonly usersPageCount = computed(() => Math.max(1, Math.ceil(this.dashboardUsers().length / this.usersPageSize())));
  protected readonly currentUsersPage = computed(() => Math.min(this.usersPage(), this.usersPageCount()));
  protected readonly paginatedUsers = computed(() => {
    const start = (this.currentUsersPage() - 1) * this.usersPageSize();
    return this.dashboardUsers().slice(start, start + this.usersPageSize());
  });
  protected readonly usersPageStart = computed(() => this.dashboardUsers().length === 0
    ? 0
    : (this.currentUsersPage() - 1) * this.usersPageSize() + 1);
  protected readonly usersPageEnd = computed(() => Math.min(
    this.currentUsersPage() * this.usersPageSize(),
    this.dashboardUsers().length
  ));

  protected readonly switchableUsers = computed(() => this.users());
  protected readonly userAliases = computed(() => {
    const usersByAlias = new Map<string, User[]>();
    for (const user of this.users()) {
      const alias = user.email.split('@')[0];
      const key = alias.toLowerCase();
      const group = usersByAlias.get(key);
      if (group) {
        group.push(user);
      } else {
        usersByAlias.set(key, [user]);
      }
    }

    const aliases = new Map<string, string>();
    for (const users of usersByAlias.values()) {
      users.forEach((user, index) => {
        const alias = user.email.split('@')[0];
        aliases.set(user._id, users.length === 1 ? alias : `${alias}${index + 1}`);
      });
    }
    return aliases;
  });

  protected readonly filteredEmpresas = computed(() => {
    const term = this.empresaQuery().trim().toLowerCase();
    if (!term) {
      return this.empresas();
    }
    return this.empresas().filter((empresa) => {
      return `${empresa.name} ${empresa.rubro}`.toLowerCase().includes(term);
    });
  });

  protected readonly filteredTasks = computed(() => {
    const term = this.taskQuery().trim().toLowerCase();
    const allTasks = this.tasks();
    const filterStatus = this.currentFilterStatus();
    const selectedUserId = this.selectedTaskUserId();

    // Filter by selected user first (if admin)
    let userTasks = allTasks;
    if (this.currentUser()?.role === 'admin' && selectedUserId !== 'all') {
      userTasks = allTasks.filter(task => task.userId?._id === selectedUserId);
    }

    let filteredByStatus = userTasks;
    if (filterStatus !== 'all') {
      if (filterStatus === 'ejecutando' || filterStatus === 'acumulada') {
        filteredByStatus = userTasks.filter(task => task.status === filterStatus && !task.isDeleted);
      } else if (filterStatus === 'completada') {
        filteredByStatus = userTasks.filter(task => task.status === filterStatus);
      } else if (filterStatus === 'eliminadas') {
        filteredByStatus = userTasks.filter(task => task.isDeleted);
      }
    }

    if (!term) {
      return filteredByStatus;
    }
    return filteredByStatus.filter(task => {
      const taskNameMatch = task.name.toLowerCase().includes(term);
      const userNameMatch = this.currentUser()?.role === 'admin' && task.userId?.name.toLowerCase().includes(term);
      return taskNameMatch || !!userNameMatch;
    });
  });

  protected readonly orderedFilteredTasks = computed(() => {
    const tasks = [...this.filteredTasks()].sort((first, second) => {
      const dateOrder = Date.parse(first.createdAt) - Date.parse(second.createdAt);
      return dateOrder || first._id.localeCompare(second._id);
    });
    return this.taskListOrder() === 'asc' ? tasks : tasks.reverse();
  });

  protected readonly totalUsersCount = computed(() => this.users().length);
  protected readonly adminCount = computed(() => this.users().filter(u => u.role === 'admin').length);
  protected readonly editorCount = computed(() => this.users().filter(u => u.role === 'editor').length);
  protected readonly viewerCount = computed(() => this.users().filter(u => u.role === 'viewer').length);
  protected readonly userFilterStatus = signal<'all' | 'admin' | 'editor' | 'viewer'>('all');
  protected readonly usersPage = signal(1);
  protected readonly usersPageSize = signal(5);
  protected readonly timerTick = signal(Date.now());
  protected readonly presenceTick = signal(Date.now());
  protected readonly calendarMonth = signal(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  protected readonly calendarEvents = signal<CalendarEvent[]>([]);
  protected readonly calendarEventTitle = signal('');
  protected readonly calendarEventDate = signal(this.toDateKey(new Date()));
  private timerIntervalId: ReturnType<typeof setInterval> | null = null;
  private notificationIntervalId: ReturnType<typeof setInterval> | null = null;
  private presenceIntervalId: ReturnType<typeof setInterval> | null = null;
  private mobileBackGuardActive = false;
  private mobileBackGuardUrl = '';
  protected readonly notifications = signal<AppNotification[]>([]);
  protected readonly isNotificationMenuOpen = signal(false);
  protected readonly unreadNotificationsCount = computed(() => this.notifications().filter(notification => !notification.read).length);

  protected readonly calendarMonthLabel = computed(() => this.calendarMonth().toLocaleDateString('es-ES', {
    month: 'long',
    year: 'numeric'
  }));

  protected readonly calendarDays = computed<CalendarDay[]>(() => {
    const month = this.calendarMonth();
    const firstDay = new Date(month.getFullYear(), month.getMonth(), 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const daysInPreviousMonth = new Date(month.getFullYear(), month.getMonth(), 0).getDate();
    const todayKey = this.toDateKey(new Date());
    const days: CalendarDay[] = [];

    for (let index = 0; index < 42; index += 1) {
      const dayOffset = index - startOffset;
      let date: Date;
      let day: number;
      let isCurrentMonth = true;

      if (dayOffset < 0) {
        date = new Date(month.getFullYear(), month.getMonth() - 1, daysInPreviousMonth + dayOffset + 1);
        day = date.getDate();
        isCurrentMonth = false;
      } else if (dayOffset >= daysInMonth) {
        date = new Date(month.getFullYear(), month.getMonth() + 1, dayOffset - daysInMonth + 1);
        day = date.getDate();
        isCurrentMonth = false;
      } else {
        date = new Date(month.getFullYear(), month.getMonth(), dayOffset + 1);
        day = dayOffset + 1;
      }

      const dateKey = this.toDateKey(date);
      days.push({ date: dateKey, day, isCurrentMonth, isToday: dateKey === todayKey });
    }
    return days;
  });

  constructor(
    @Inject(PLATFORM_ID) private platformId: object,
    private swPush: SwPush,
    private route: ActivatedRoute,
    private router: Router
  ) {
    this.route.data.subscribe(data => {
      const view = data['adminView'] as AdminView | undefined;
      if (view) this.adminView.set(view);
      const status = data['filterStatus'];
      if (status === 'ejecutando' || status === 'acumulada' || status === 'completada' || status === 'eliminadas') {
        this.currentFilterStatus.set(status);
      } else {
        this.currentFilterStatus.set('all');
      }
    });

    if (isPlatformBrowser(this.platformId)) {
      this.showBackButton.set(localStorage.getItem(SHOW_BACK_BUTTON_KEY) !== 'false');
      try {
        const savedPosition = JSON.parse(localStorage.getItem(BACK_BUTTON_POSITION_KEY) ?? 'null') as { left?: number; top?: number } | null;
        if (savedPosition && Number.isFinite(savedPosition.left) && Number.isFinite(savedPosition.top)) {
          this.backButtonPosition.set({
            left: Math.max(0, Math.min(savedPosition.left!, window.innerWidth - 52)),
            top: Math.max(0, Math.min(savedPosition.top!, window.innerHeight - 52))
          });
        }
      } catch {
        this.backButtonPosition.set(null);
      }
      const urlParams = new URLSearchParams(window.location.search);
      const loginAsId = urlParams.get('loginAs');
      
      if (loginAsId) {
        this.sharedLoginUserId.set(loginAsId);
        const newUrl = window.location.origin + window.location.pathname;
        window.history.replaceState({}, '', newUrl);
      } else if (getAuthToken()) {
        void this.restoreSession();
      }
      window.addEventListener(AUTH_EXPIRED_EVENT, this.handleAuthExpired);
      document.addEventListener('visibilitychange', this.onPresenceVisibilityChange);
      this.loadCalendarEvents();
      document.addEventListener('click', this.captureNavigationState, true);
      document.addEventListener('click', this.onDocumentClick);
      window.addEventListener('popstate', this.onMobileBack);
      this.timerIntervalId = setInterval(() => {
        this.timerTick.set(Date.now());
        this.notifyExpiredTasks();
      }, 1000);
      this.notificationIntervalId = setInterval(() => void this.loadNotifications(), 30000);
      this.presenceIntervalId = setInterval(() => void this.refreshPresence(), 30000);
    }
  }

  ngOnDestroy() {
    if (isPlatformBrowser(this.platformId)) {
      window.removeEventListener(AUTH_EXPIRED_EVENT, this.handleAuthExpired);
      document.removeEventListener('visibilitychange', this.onPresenceVisibilityChange);
      document.removeEventListener('click', this.captureNavigationState, true);
      document.removeEventListener('click', this.onDocumentClick);
      window.removeEventListener('popstate', this.onMobileBack);
      if (this.timerIntervalId) clearInterval(this.timerIntervalId);
      if (this.notificationIntervalId) clearInterval(this.notificationIntervalId);
      if (this.presenceIntervalId) clearInterval(this.presenceIntervalId);
    }
  }

  private readonly handleAuthExpired = () => this.logout(true);
  private readonly onPresenceVisibilityChange = () => {
    if (document.visibilityState === 'visible') void this.refreshPresence();
  };

  private async restoreSession() {
    try {
      const response = await apiFetch(`${API_BASE}/api/auth/me`, { cache: 'no-cache' });
      if (!response.ok) {
        this.logout();
        return;
      }
      const user: User = await response.json();
      this.realUser.set(user);
      this._performLogin(user);
      void this.loadUsers();
      void this.loadEmpresas();
    } catch (error) {
      this.error.set(String(error));
    }
  }

  private readonly onDocumentClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    if (this.isNotificationMenuOpen() && !target.closest('.notification-menu-container')) {
      this.isNotificationMenuOpen.set(false);
    }
    if (this.isProfileMenuOpen() && !target.closest('.profile-avatar')) {
      this.isProfileMenuOpen.set(false);
    }
    if (this.isSidebarOpen() && !target.closest('.sidebar, .hamburger-menu')) {
      this.isSidebarOpen.set(false);
    }
    if (this.isCompanyDropdownOpen()) {
      if (!target.closest('.custom-dropdown')) {
        this.isCompanyDropdownOpen.set(false);
      }
    }
    // La variable 'target' estaba fuera de alcance aquí.
    if (this.isUserFilterDropdownOpen() && !target.closest('.user-task-filter')) {
      this.isUserFilterDropdownOpen.set(false);
    }
    if (this.isUsersDropdownOpen() && !target.closest('.users-name-picker')) {
      this.isUsersDropdownOpen.set(false);
    }
    if (this.openTaskStatusMenuId() && !target.closest('.task-status-control')) {
      this.openTaskStatusMenuId.set(null);
    }
  };

  private readonly onMobileBack = () => {
    if (!this.currentUser() || window.location.href !== this.mobileBackGuardUrl) return;
    this.goBack();
    window.history.pushState({ taskListMobileBackGuard: true }, '', this.mobileBackGuardUrl);
  };

  private readonly captureNavigationState = (event: MouseEvent) => {
    const target = event.target;
    if (!this.currentUser() || !(target instanceof Element)) return;
    const control = target.closest('button, a, summary, select, [role="button"]');
    if (!control || control.closest('.floating-back-button') || control.hasAttribute('data-navigation-ignore')) return;

    const snapshot: NavigationSnapshot = {
      adminView: this.adminView(),
      scrollY: window.scrollY,
      sidebarOpen: this.isSidebarOpen(),
      calendarOpen: this.isCalendarOpen(),
      taskListNumbered: this.isTaskListNumbered(),
      taskListOrder: this.taskListOrder(),
      taskFormVisible: this.isTaskFormVisible(),
      taskForm: this.taskForm(),
      editingTask: this.editingTask(),
      userFormVisible: this.isUserFormVisible(),
      userForm: this.form(),
      editingId: this.editingId(),
      editingUser: this.editingUser(),
      previousAdminView: this.previousAdminView(),
      empresaFormVisible: this.isEmpresaFormVisible(),
      empresaForm: this.empresaForm(),
      editingEmpresaId: this.editingEmpresaId(),
      selectedEmpresa: this.selectedEmpresa(),
      profileMenuOpen: this.isProfileMenuOpen(),
      notificationMenuOpen: this.isNotificationMenuOpen(),
      loginModalUser: this.loginModalUser(),
      permissionsModalUser: this.permissionsModalUser(),
      companyDropdownOpen: this.isCompanyDropdownOpen(),
      userFilterDropdownOpen: this.isUserFilterDropdownOpen(),
      usersDropdownOpen: this.isUsersDropdownOpen(),
      userSearchOpen: this.isUserSearchOpen(),
      userQuery: this.query(),
      userFilterStatus: this.userFilterStatus(),
      usersPage: this.usersPage(),
      usersPageSize: this.usersPageSize(),
      filterStatus: this.currentFilterStatus(),
      selectedTaskUserId: this.selectedTaskUserId(),
      taskQuery: this.taskQuery(),
      taskUserSearch: this.taskUserSearch(),
      empresaQuery: this.empresaQuery(),
      calendarMonth: this.calendarMonth(),
      calendarEventDate: this.calendarEventDate(),
      calendarEventTitle: this.calendarEventTitle(),
      error: this.error(),
      showPassword: this.showPassword()
    };
    this.navigationHistory.update(history => [...history, snapshot]);
  };

  protected updateQuery(value: string) {
    this.query.set(value);
    this.usersPage.set(1);
  }

  protected setUserFilterStatus(status: 'all' | 'admin' | 'editor' | 'viewer') {
    this.userFilterStatus.set(status);
    this.usersPage.set(1);
  }

  protected setUsersPage(page: number) {
    this.usersPage.set(Math.max(1, Math.min(page, this.usersPageCount())));
  }

  protected setUsersPageSize(pageSize: number) {
    if (![5, 10, 25].includes(pageSize)) return;
    this.usersPageSize.set(pageSize);
    this.usersPage.set(1);
  }

  protected selectUserFromList(user: User) {
    this.query.set(user.name);
    this.usersPage.set(1);
    this.isUsersDropdownOpen.set(false);
  }

  protected updateField(field: 'name' | 'email' | 'role' | 'password', value: string) {
    this.form.update((current) => ({...current, [field]: value}));
  }

  protected updateCompanySelection(companyId: string, isSelected: boolean) {
    this.form.update(current => {
      const companyIds = isSelected
        ? [...current.companyIds, companyId]
        : current.companyIds.filter(id => id !== companyId);
      return { ...current, companyIds };
    });
  }

  protected async onSubmit(event: Event) {
    event.preventDefault();
    await this.saveUser();
  }

  protected openAddUserForm(isAdmin: boolean = false) {
    this.resetForm();
    this.isUserFormVisible.set(true);
    if (isAdmin) {
      this.form.update(f => ({ ...f, role: 'admin' }));
    }
  }

  protected toggleSidebar() {
    this.isSidebarOpen.update((isOpen) => !isOpen);
  }

  protected goBack() {
    if (!this.currentUser()) {
      if (typeof window !== 'undefined') {
        const referrer = document.referrer;
        if (referrer && new URL(referrer).origin === window.location.origin) {
          window.history.back();
        } else {
          window.location.assign('/');
        }
      }
      return;
    }

    const history = this.navigationHistory();
    const previousState = history[history.length - 1];
    if (previousState) {
      this.navigationHistory.set(history.slice(0, -1));
      this.restoreNavigationState(previousState);
      return;
    }

    this.adminView.set('tasks');
    this.isSidebarOpen.set(false);
    this.isCalendarOpen.set(false);
    this.isProfileMenuOpen.set(false);
    this.isNotificationMenuOpen.set(false);
    this.loginModalUser.set(null);
    this.permissionsModalUser.set(null);
    this.isTaskFormVisible.set(false);
    this.editingTask.set(null);
    this.isUserFormVisible.set(false);
    this.editingId.set(null);
    this.editingUser.set(null);
    this.isEmpresaFormVisible.set(false);
    this.editingEmpresaId.set(null);
    this.selectedEmpresa.set(null);
    this.isCompanyDropdownOpen.set(false);
    this.isUserFilterDropdownOpen.set(false);
    this.isUsersDropdownOpen.set(false);
    this.isTaskListNumbered.set(false);
    this.currentFilterStatus.set('all');
    this.selectedTaskUserId.set('all');
    this.taskQuery.set('');
    this.previousAdminView.set(null);
    this.error.set(null);
    window.scrollTo(0, 0);
  }

  private restoreNavigationState(snapshot: NavigationSnapshot) {
    this.adminView.set(snapshot.adminView);
    this.isSidebarOpen.set(snapshot.sidebarOpen);
    this.isCalendarOpen.set(snapshot.calendarOpen);
    this.isTaskListNumbered.set(snapshot.taskListNumbered);
    this.taskListOrder.set(snapshot.taskListOrder);
    this.isTaskFormVisible.set(snapshot.taskFormVisible);
    this.taskForm.set(snapshot.taskForm);
    this.editingTask.set(snapshot.editingTask);
    this.isUserFormVisible.set(snapshot.userFormVisible);
    this.form.set(snapshot.userForm);
    this.editingId.set(snapshot.editingId);
    this.editingUser.set(snapshot.editingUser);
    this.previousAdminView.set(snapshot.previousAdminView);
    this.isEmpresaFormVisible.set(snapshot.empresaFormVisible);
    this.empresaForm.set(snapshot.empresaForm);
    this.editingEmpresaId.set(snapshot.editingEmpresaId);
    this.selectedEmpresa.set(snapshot.selectedEmpresa);
    this.isProfileMenuOpen.set(snapshot.profileMenuOpen);
    this.isNotificationMenuOpen.set(snapshot.notificationMenuOpen);
    this.loginModalUser.set(snapshot.loginModalUser);
    this.permissionsModalUser.set(snapshot.permissionsModalUser);
    this.isCompanyDropdownOpen.set(snapshot.companyDropdownOpen);
    this.isUserFilterDropdownOpen.set(snapshot.userFilterDropdownOpen);
    this.isUsersDropdownOpen.set(snapshot.usersDropdownOpen);
    this.isUserSearchOpen.set(snapshot.userSearchOpen);
    this.query.set(snapshot.userQuery);
    this.userFilterStatus.set(snapshot.userFilterStatus);
    this.usersPage.set(snapshot.usersPage);
    this.usersPageSize.set(snapshot.usersPageSize);
    this.currentFilterStatus.set(snapshot.filterStatus);
    this.selectedTaskUserId.set(snapshot.selectedTaskUserId);
    this.taskQuery.set(snapshot.taskQuery);
    this.taskUserSearch.set(snapshot.taskUserSearch);
    this.empresaQuery.set(snapshot.empresaQuery);
    this.calendarMonth.set(snapshot.calendarMonth);
    this.calendarEventDate.set(snapshot.calendarEventDate);
    this.calendarEventTitle.set(snapshot.calendarEventTitle);
    this.error.set(snapshot.error);
    this.showPassword.set(snapshot.showPassword);
    requestAnimationFrame(() => window.scrollTo(0, snapshot.scrollY));
  }

  protected onBackButtonClick() {
    if (this.backButtonWasDragged) {
      this.backButtonWasDragged = false;
      return;
    }
    this.goBack();
  }

  protected startBackButtonDrag(event: PointerEvent) {
    if (event.button !== 0) return;
    const button = event.currentTarget as HTMLButtonElement;
    const rect = button.getBoundingClientRect();
    this.backButtonDragStart = {
      pointerId: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      left: rect.left,
      top: rect.top
    };
    this.backButtonWasDragged = false;
    button.setPointerCapture(event.pointerId);
  }

  protected moveBackButton(event: PointerEvent) {
    const start = this.backButtonDragStart;
    if (!start || start.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - start.pointerX;
    const deltaY = event.clientY - start.pointerY;
    if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) this.backButtonWasDragged = true;
    if (!this.backButtonWasDragged) return;

    const left = Math.max(0, Math.min(start.left + deltaX, window.innerWidth - 52));
    const top = Math.max(0, Math.min(start.top + deltaY, window.innerHeight - 52));
    const position = { left, top };
    this.backButtonPosition.set(position);
    localStorage.setItem(BACK_BUTTON_POSITION_KEY, JSON.stringify(position));
  }

  protected endBackButtonDrag(event: PointerEvent) {
    if (this.backButtonDragStart?.pointerId === event.pointerId) {
      this.backButtonDragStart = null;
    }
  }

  protected setShowBackButton(show: boolean) {
    this.showBackButton.set(show);
    localStorage.setItem(SHOW_BACK_BUTTON_KEY, String(show));
  }

  // --- User "Session" Management ---

  protected handleLoginSuccess(user: User) {
    this.sharedLoginUserId.set(null);
    this.realUser.set(user);
    this._performLogin(user);
    void this.loadUsers();
    void this.loadEmpresas();
  }

  protected login(user: User) {
    this.loginModalUser.set(user);
    this.passwordInput.set('');
    this.loginError.set(null);
    this.isSidebarOpen.set(false);
  }

  protected getUserDisplayName(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length < 3) return parts.join(' ');
    return `${parts[0]} ${parts[parts.length - 1]}`;
  }

  protected getUserPresenceText(user: User): string {
    const now = this.presenceTick();
    const lastActiveAt = user.lastActiveAt ? Date.parse(user.lastActiveAt) : Number.NaN;

    if (user.isOnline !== false && Number.isFinite(lastActiveAt) && now - lastActiveAt < 90_000) {
      return '🟢 En línea';
    }
    if (!Number.isFinite(lastActiveAt)) {
      return 'Sin registro';
    }
    return `Última vez en la aplicación: ${new Date(lastActiveAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}`;
  }

  private _performLogin(user: User) {
    this.currentUser.set(user);
    this.navigationHistory.set([]);
    this.presenceTick.set(Date.now());
    void this.sendPresenceHeartbeat();
    if (!this.mobileBackGuardActive && isPlatformBrowser(this.platformId)) {
      this.mobileBackGuardUrl = window.location.href;
      window.history.pushState({ taskListMobileBackGuard: true }, '', this.mobileBackGuardUrl);
      this.mobileBackGuardActive = true;
    }
    void this.loadTasks(); // Load tasks for the newly "logged-in" user
    void this.loadNotifications();
    if (user.role === 'admin') {
      void this.registerAdminPushSubscription();
    }
    if (user.role === 'admin') {
      void this.loadEmpresas();
    }
    this.isSidebarOpen.set(false);
  }

  private async loadNotifications() {
    const user = this.currentUser();
    if (!user || user.role !== 'admin') return;
    try {
      const response = await apiFetch(`${API_BASE}/api/notifications`, { cache: 'no-cache' });
      if (response.ok) this.notifications.set(await response.json());
    } catch {
      // Notification polling must not interrupt the task dashboard.
    }
  }

  private async refreshPresence() {
    if (!this.currentUser() || document.visibilityState !== 'visible') return;

    this.presenceTick.set(Date.now());
    await this.sendPresenceHeartbeat();
    if (this.currentUser()?.role === 'admin') {
      await this.loadUsers(false);
    }
  }

  private async sendPresenceHeartbeat() {
    if (!this.currentUser() || document.visibilityState !== 'visible') return;

    try {
      const response = await apiFetch(`${API_BASE}/api/auth/heartbeat`, { method: 'POST' });
      if (!response.ok) {
        throw new Error('No se pudo actualizar el estado en línea.');
      }
    } catch (error) {
      console.warn('No se pudo actualizar la presencia del usuario:', error);
    }
  }

  protected async markNotificationAsRead(notification: AppNotification) {
    const user = this.currentUser();
    if (!user || notification.read) return;
    await apiFetch(`${API_BASE}/api/notifications/${notification._id}/read`, { method: 'PUT' });
    this.notifications.update(current => current.map(item => item._id === notification._id ? { ...item, read: true } : item));
    setTimeout(() => {
      this.notifications.update(current => current.filter(item => item._id !== notification._id));
    }, 15 * 60 * 1000);
  }

  private async registerAdminPushSubscription() {
    if (!isPlatformBrowser(this.platformId) || !this.swPush.isEnabled || !('Notification' in window)) return;
    try {
      const permission = Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
      if (permission !== 'granted') return;

      const keyResponse = await apiFetch(`${API_BASE}/api/push/public-key`);
      if (!keyResponse.ok) return;
      const { publicKey } = await keyResponse.json();
      await navigator.serviceWorker.ready;
      const subscription = await this.swPush.requestSubscription({ serverPublicKey: publicKey });
      await apiFetch(`${API_BASE}/api/push/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription)
      });
    } catch (error) {
      console.warn('No se pudo registrar la suscripción push:', error);
    }
  }


  protected copyShareUrl(user: User) {
    const url = `${window.location.origin}/?loginAs=${user._id}`;
    navigator.clipboard.writeText(url).then(() => {
      alert('URL COPIADA AL PORTAPAPELES');
    });
    this.isProfileMenuOpen.set(false);
  }

  protected viewMyTasks(user: User) {
    void this.router.navigateByUrl(`/tareas/${user._id}`);
    this.isProfileMenuOpen.set(false);
  }

  protected logout(force = false) {
    const realUser = this.realUser();

    // If we are impersonating (current user is not the real user),
    // then "logout" means going back to the real user's view.
    if (!force && realUser && realUser._id !== this.currentUser()?._id) {
        this._performLogin(realUser);
        this.adminView.set('users');
        // When an admin returns to their panel, they should see all users.
        void this.loadUsers();
        return;
    }

    // Otherwise, perform a full logout.
    if (!force) void this.notifyPresenceLogout();
    clearAuthToken();
    this.currentUser.set(null);
    this.realUser.set(null); // Clear real user on full logout
    this.tasks.set([]);
    this.notifications.set([]);
    this.adminView.set('users');
    this.navigationHistory.set([]);
    this.selectedEmpresa.set(null);
    this.isSidebarOpen.set(false);
  }

  private async notifyPresenceLogout() {
    try {
      const response = await apiFetch(`${API_BASE}/api/auth/logout`, { method: 'POST' });
      if (!response.ok) {
        throw new Error('No se pudo actualizar el estado del usuario.');
      }
    } catch (error) {
      console.warn('No se pudo cerrar la presencia del usuario:', error);
    }
  }

  protected async loadUsers(showLoading = true) {
    if (showLoading) {
      this.loading.set(true);
      this.error.set(null);
    }

    try {
      const response = await apiFetch(`${API_BASE}/api/users`, { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error('No se pudieron cargar los usuarios');
      }

      this.users.set(await response.json());
    } catch (err) {
      this.error.set(String(err));
    } finally {
      if (showLoading) this.loading.set(false);
    }
  }

  protected async saveUser() {
    const { name, email, role, password, companyIds } = this.form();
    if (!name.trim() || !email.trim()) {
      this.error.set('Completa nombre y correo para guardar');
      return;
    }

    if (!this.editingId() && !password.trim()) {
      this.error.set('La clave es obligatoria para crear un nuevo usuario.');
      return;
    }

    try {
      const method = this.editingId() ? 'PUT' : 'POST';
      const url = this.editingId() ? `${API_BASE}/api/users/${this.editingId()}` : `${API_BASE}/api/users`;
      const response = await apiFetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ name: name.trim(), email: email.trim(), role, password, companyIds })
      });

      if (!response.ok) {
        // Try to get a specific message from the JSON response body
        let errorMessage = 'No se pudo guardar el usuario';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) {
          // The response was not JSON, or there was another error.
          // The generic error message will be used.
        }
        throw new Error(errorMessage);
      }

      const savedUser = await response.json();
      if (this.editingId()) {
        this.users.update((current) => current.map((user) => (user._id === savedUser._id ? savedUser : user))
        );
      } else {
        this.users.update((current) => [savedUser, ...current]);
      }
      this.usersPage.set(1);

      // After saving a user, company assignments might have changed.
      // Reload the companies to get the updated `assignedUser` info.
      void this.loadEmpresas();

      this.loadCalendarEvents();
      this.resetForm();
      this.isUserFormVisible.set(false);
    } catch (err) {
      this.error.set(String(err));
    }
  }

  private toDateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private loadCalendarEvents() {
    if (!isPlatformBrowser(this.platformId)) return;
    const storedEvents = localStorage.getItem('task-list-calendar-events');
    if (!storedEvents) return;
    try {
      this.calendarEvents.set(JSON.parse(storedEvents) as CalendarEvent[]);
    } catch {
      localStorage.removeItem('task-list-calendar-events');
    }
  }

  private saveCalendarEvents(events: CalendarEvent[]) {
    this.calendarEvents.set(events);
    if (isPlatformBrowser(this.platformId)) {
      localStorage.setItem('task-list-calendar-events', JSON.stringify(events));
    }
  }

  protected eventsForDate(date: string): CalendarEvent[] {
    return this.calendarEvents().filter(event => event.date === date);
  }

  protected calendarDayEventLabel(date: string): string {
    return this.eventsForDate(date).map(event => event.title).join(' | ');
  }

  protected nextCalendarEvent(): CalendarEvent | null {
    const today = this.toDateKey(new Date());
    return this.calendarEvents()
      .filter(event => event.date >= today)
      .sort((first, second) => first.date.localeCompare(second.date))[0] ?? null;
  }

  protected nextCalendarEventLabel(): string {
    const event = this.nextCalendarEvent();
    if (!event) return '';
    const eventDate = new Date(`${event.date}T00:00:00`).toLocaleDateString('es-ES', {
      day: 'numeric',
      month: 'short'
    });
    return `${eventDate}: ${event.title}`;
  }

  protected previousCalendarMonth() {
    const current = this.calendarMonth();
    this.calendarMonth.set(new Date(current.getFullYear(), current.getMonth() - 1, 1));
  }

  protected nextCalendarMonth() {
    const current = this.calendarMonth();
    this.calendarMonth.set(new Date(current.getFullYear(), current.getMonth() + 1, 1));
  }

  protected goToCurrentMonth() {
    const today = new Date();
    this.calendarMonth.set(new Date(today.getFullYear(), today.getMonth(), 1));
    this.calendarEventDate.set(this.toDateKey(today));
  }

  protected selectCalendarDate(date: string) {
    this.calendarEventDate.set(date);
  }

  protected updateCalendarEventTitle(value: string) {
    this.calendarEventTitle.set(value);
  }

  protected addCalendarEvent(event: Event) {
    event.preventDefault();
    if (this.currentUser()?.role !== 'admin') return;
    const title = this.calendarEventTitle().trim();
    if (!title || !this.calendarEventDate()) return;
    const newEvent: CalendarEvent = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      date: this.calendarEventDate(),
      title
    };
    this.saveCalendarEvents([...this.calendarEvents(), newEvent]);
    this.calendarEventTitle.set('');
  }

  protected removeCalendarEvent(eventId: string) {
    if (this.currentUser()?.role !== 'admin') return;
    this.saveCalendarEvents(this.calendarEvents().filter(event => event.id !== eventId));
  }

  protected editUser(user: User) {
    // Check if this action is coming from the profile menu (editing the current user)
    const isEditingCurrentUser = this.currentUser()?._id === user._id;

    if (isEditingCurrentUser && user.role !== 'admin' && !user.canEditProfile) {
      this.error.set('No tienes permiso para editar tu perfil.');
      return;
    }

    if (isEditingCurrentUser) {
      this.isProfileMenuOpen.set(false);
      // If the "real" user is an admin, they are the one who can see the admin panel.
      // We need to switch to the correct view to show the user edit form.
      if (this.realUser()?.role === 'admin') {
        const currentView = this.adminView();
        // Admin users are edited in 'configuraciones', others in 'users'
        const targetView = user.role === 'admin' ? 'configuraciones' : 'users';

        if (currentView !== targetView) {
          this.previousAdminView.set(currentView);
        } else {
          this.previousAdminView.set(null);
        }
        this.setAdminView(targetView);
      }
    }

    // Common logic for all user edits
    this.editingId.set(user._id);
    this.editingUser.set(user);
    this.form.set({ name: user.name, email: user.email, role: user.role, password: '', companyIds: user.companies?.map(c => c._id) ?? [] });
    this.isUserFormVisible.set(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  protected cancelEdit() {
    this.resetForm();
    this.isUserFormVisible.set(false);
  }

  protected backToPreviousAdminView() {
    const previousView = this.previousAdminView();
    this.cancelEdit();
    if (previousView) {
      this.adminView.set(previousView);
    }
  }

  protected resetForm() {
    this.editingId.set(null);
    this.editingUser.set(null);
    this.form.set({ name: '', email: '', role: 'viewer', password: '', companyIds: []});
    this.error.set(null);
    this.previousAdminView.set(null);
  }

  protected async deleteUser(user: User) {
    if (user.role === 'admin') {
      const adminCount = this.users().filter(u => u.role === 'admin').length;
      if (adminCount <= 3) {
        this.error.set('Primero asigna el rol a otro usuario, agrega un nuevo administrador en crear usuario');
        return;
      }
    }

    if (!confirm(`¿Estás seguro de que quieres eliminar al usuario "${user.name}"?`)) {
      return;
    }
    try {
      const response = await apiFetch(`${API_BASE}/api/users/${user._id}`, { method: 'DELETE' });
      if (!response.ok) {
        let errorMessage = 'No se pudo eliminar el usuario';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) {
          // The response was not JSON, or there was another error.
          // The generic error message will be used.
        }
        throw new Error(errorMessage);
      }

      this.users.update((current) => current.filter((item) => item._id !== user._id));
      this.usersPage.set(1);

      // If the deleted user had companies assigned, they are now unassigned.
      // Reload the companies list to reflect this change.
      void this.loadEmpresas();
    } catch (err) {
      this.error.set(String(err));
    }
  }

  protected trackById(index: number, user: User) {
    return user._id;
  }

  protected trackEmpresaById(index: number, empresa: Empresa) {
    return empresa._id;
  }

  // --- Company Management Methods ---

  protected setAdminView(view: 'tasks' | 'users' | 'empresas' | 'configuraciones') {
    this.adminView.set(view);
    const section = view === 'tasks' ? 'tareas' : view === 'users' ? 'usuarios' : view;
    void this.router.navigateByUrl(`/${section}`);
  }

  protected selectEmpresa(empresa: Empresa) {
    if (this.selectedEmpresa()?._id === empresa._id) {
      this.selectedEmpresa.set(null);
    } else {
      this.selectedEmpresa.set(empresa);
    }
    this.isSidebarOpen.set(false);
  }

  protected updateEmpresaQuery(value: string) {
    this.empresaQuery.set(value);
  }

  protected updateEmpresaField(field: 'name' | 'rubro', value: string) {
    this.empresaForm.update((current) => ({...current, [field]: value}));
  }

  protected async onEmpresaSubmit(event: Event) {
    event.preventDefault();
    await this.saveEmpresa();
  }

  protected async loadEmpresas() {
    this.loading.set(true);
    this.error.set(null);
    try {
      const response = await apiFetch(`${API_BASE}/api/empresas`, { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error('No se pudieron cargar las empresas');
      }
      this.empresas.set(await response.json());
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async saveEmpresa() {
    const { name, rubro } = this.empresaForm();
    if (!name.trim() || !rubro.trim()) {
      this.error.set('Completa Nombre y Rubro para guardar');
      return;
    }

    try {
      const method = this.editingEmpresaId() ? 'PUT' : 'POST';
      const url = this.editingEmpresaId() ? `${API_BASE}/api/empresas/${this.editingEmpresaId()}` : `${API_BASE}/api/empresas`;
      const response = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), rubro: rubro.trim() })
      });

      if (!response.ok) {
        // Try to get a specific message from the JSON response body
        let errorMessage = 'No se pudo guardar la empresa';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) {
          // The response was not JSON, or there was another error.
          // The generic error message will be used.
        }
        throw new Error(errorMessage);
      }

      const savedEmpresa = await response.json();
      if (this.editingEmpresaId()) {
        this.empresas.update((current) => current.map((empresa) => (empresa._id === savedEmpresa._id ? savedEmpresa : empresa)));
      } else {
        this.empresas.update((current) => [savedEmpresa, ...current]);
      }

      this.resetEmpresaForm();
      this.isEmpresaFormVisible.set(false);
    } catch (err) {
      this.error.set(String(err));
    }
  }

  protected openAddEmpresaForm() {
    this.resetEmpresaForm();
    this.isEmpresaFormVisible.set(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  protected editEmpresa(empresa: Empresa) {
    this.editingEmpresaId.set(empresa._id);
    this.empresaForm.set({ name: empresa.name, rubro: empresa.rubro });
    this.isEmpresaFormVisible.set(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  protected cancelEditEmpresa() {
    this.resetEmpresaForm();
    this.isEmpresaFormVisible.set(false);
  }

  protected resetEmpresaForm() {
    this.editingEmpresaId.set(null);
    this.empresaForm.set({ name: '', rubro: '' });
    this.error.set(null);
  }

  protected async deleteEmpresa(empresa: Empresa) {
    if (!confirm(`¿Estás seguro de que quieres eliminar la empresa "${empresa.name}"?`)) {
      return;
    }
    try {
      const response = await apiFetch(`${API_BASE}/api/empresas/${empresa._id}`, { method: 'DELETE' });
      if (!response.ok) {
        throw new Error('No se pudo eliminar la empresa');
      }
      this.empresas.update((current) => current.filter((item) => item._id !== empresa._id));
    } catch (err) {
      this.error.set(String(err));
    }
  }

  protected trackTaskById(index: number, task: Task) {
    return task._id;
  }

  protected showTaskCard(taskId: string) {
    this.isTaskListNumbered.set(false);
    setTimeout(() => {
      document.getElementById(`task-card-${taskId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  protected selectTaskUser(userId: string | 'all') {
    this.selectedTaskUserId.set(userId);
    this.taskUserSearch.set('');
    this.isUserFilterDropdownOpen.set(false);
  }

  protected updateTaskUserSearch(value: string) {
    this.taskUserSearch.set(value);
  }

  protected updateTaskQuery(value: string) {
    this.taskQuery.set(value);
  }

  protected toggleTaskList() {
    this.isTaskListNumbered.update(isNumbered => !isNumbered);
  }

  protected toggleTaskListOrder() {
    this.taskListOrder.update(order => order === 'asc' ? 'desc' : 'asc');
  }

  protected getUserCompanyList(userId: string): NonNullable<User['companies']> {
    const user = this.users().find(u => u._id === userId);
    return user?.companies ?? [];
  }

  protected openTaskCompany(company: NonNullable<User['companies']>[number]) {
    const empresa = this.empresas().find(item => item._id === company._id);
    if (!empresa) return;

    if (this.currentUser()?.role === 'admin') {
      this.setAdminView('empresas');
      this.isEmpresaFormVisible.set(false);
      this.empresaQuery.set('');
      setTimeout(() => {
        document.getElementById(`empresa-card-${empresa._id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return;
    }

    this.selectEmpresa(empresa);
  }

  protected async loadTasks() {
    const user = this.currentUser();
    if (!user) return;

    this.taskLoading.set(true);
    this.error.set(null);
    try {
      let url = `${API_BASE}/api/tasks`;
      if (user.role === 'admin') {
        url += '?includeDeleted=true';
      }

      const response = await apiFetch(url, { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error('No se pudieron cargar las tareas del usuario.');
      }
      this.tasks.set(await response.json());
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.taskLoading.set(false);
    }
  }

  // --- Task Management Methods ---

  protected updateTaskFormField(field: 'name' | 'status' | 'userId', value: string) {
    this.taskForm.update(current => ({ ...current, [field]: value }));
  }

  protected updateTaskName(event: Event) {
    const textarea = event.target as HTMLTextAreaElement;
    this.updateTaskFormField('name', textarea.value);
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 288)}px`;
  }

  protected updateTaskTimer(value: string) {
    const timerMinutes = value ? Math.max(0, Number(value)) : null;
    this.taskForm.update(current => ({ ...current, timerMinutes }));
  }

  protected updateTaskTimerPart(part: 'timerDays' | 'timerHours' | 'timerMinutes', value: string) {
    const timerValue = value ? Math.max(0, Number(value)) : null;
    this.taskForm.update(current => ({ ...current, [part]: timerValue }));
  }

  protected async onTaskSubmit(event: Event) {
    event.preventDefault();
    const user = this.currentUser();
    if (!user) return;

    const { name, status, timerDays, timerHours, timerMinutes } = this.taskForm();
    const totalTimerMinutes = (timerDays ?? 0) * 1440 + (timerHours ?? 0) * 60 + (timerMinutes ?? 0);
    if (!name.trim()) {
      this.error.set('El nombre de la tarea es obligatorio.');
      return;
    }

    const isEditing = !!this.editingTask();
    const method = isEditing ? 'PUT' : 'POST';
    const url = isEditing ? `${API_BASE}/api/tasks/${this.editingTask()?._id}` : `${API_BASE}/api/tasks`;

    const body: { name: string; status: string; userId?: string } = {
      name: name.trim(),
      status: status,
    };

    if (user.role === 'admin') {
      Object.assign(body, { timerMinutes: totalTimerMinutes || null });
      if (totalTimerMinutes > 0) void this.requestNotificationPermission();
    }

    // Only admins can assign/re-assign tasks.
    if (user.role === 'admin' && this.taskForm().userId) {
      body.userId = this.taskForm().userId;
    }

    try {
      const response = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        let errorMessage = 'No se pudo crear la tarea';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) { /* ignore if not JSON */ }
        throw new Error(errorMessage);
      }

      const savedTask = await response.json();
      if (isEditing) {
        this.tasks.update(current => current.map(t => (t._id === savedTask._id ? savedTask : t)));
      } else {
        this.tasks.update(current => [savedTask, ...current]);
      }
      this.cancelEditTask(); // Reset form and hide it
    } catch (err) {
      this.error.set(String(err));
    }
  }

  protected openAddTaskForm() {
    this.editingTask.set(null);
    this.taskForm.set({ name: '', status: 'ejecutando', userId: this.currentUser()?._id ?? '', timerDays: null, timerHours: null, timerMinutes: null });
    this.isTaskFormVisible.set(true);
    this.error.set(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  protected editTask(task: Task) {
    const user = this.currentUser();
    if (!user) return;

    if (task.status === 'completada') {
      this.error.set('Las tareas completadas no se pueden editar.');
      return;
    }

    // Si el usuario no es administrador:
    if (user.role !== 'admin') {
      // Para editar cualquier tarea, necesita el permiso `canEditTask`.
      if (!user.canEditTask) {
        this.error.set('No tienes permiso para editar tareas.');
        return;
      }
    }
    this.editingTask.set(task);
    const totalTimerMinutes = task.timerMinutes ?? 0;
    this.taskForm.set({
      name: task.name,
      status: task.status,
      userId: task.userId._id,
      timerDays: totalTimerMinutes ? Math.floor(totalTimerMinutes / 1440) : null,
      timerHours: totalTimerMinutes ? Math.floor((totalTimerMinutes % 1440) / 60) : null,
      timerMinutes: totalTimerMinutes ? totalTimerMinutes % 60 : null,
    });
    this.isTaskFormVisible.set(false); // Oculta el formulario superior si está abierto
    this.error.set(null);
  }

  protected cancelEditTask() {
    this.editingTask.set(null);
    this.taskForm.set({ name: '', status: 'ejecutando', userId: '', timerDays: null, timerHours: null, timerMinutes: null });
    this.isTaskFormVisible.set(false);
    this.error.set(null);
  }

  protected getTaskTimerLabel(task: Task): string {
    this.timerTick();
    if (!task.timerEndsAt || task.status === 'completada' || task.isDeleted) return '';
    const remainingMs = new Date(task.timerEndsAt).getTime() - Date.now();
    if (remainingMs <= 0) return 'Tiempo agotado';
    const totalSeconds = Math.floor(remainingMs / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts: string[] = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0 || days > 0) parts.push(`${hours}h`);
    if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    return parts.join(' ');
  }

  protected getTaskCreatedDate(createdAt: string): string {
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) return '';
    return this.formatTaskDate(date);
  }

  protected getTaskTimerPeriod(task: Task): string {
    if (!task.timerEndsAt) return '';
    const end = new Date(task.timerEndsAt);
    const start = new Date(end.getTime() - (task.timerMinutes ?? 0) * 60 * 1000);
    const format = (date: Date) => `${this.formatTaskDate(date)} ${new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date)}`;
    return `Inicio: ${format(start)} · Fin: ${format(end)}`;
  }

  private formatTaskDate(date: Date): string {
    const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    return `${String(date.getDate()).padStart(2, '0')}_${months[date.getMonth()]}_${date.getFullYear()}`;
  }

  private async requestNotificationPermission() {
    if (!isPlatformBrowser(this.platformId) || !('Notification' in window)) return;
    if (Notification.permission === 'default') await Notification.requestPermission();
  }

  private notifyExpiredTasks() {
    if (!isPlatformBrowser(this.platformId) || !('Notification' in window)) return;
    const expiredTasks = this.tasks().filter(task =>
      task.timerEndsAt && task.status !== 'completada' && !task.isDeleted && new Date(task.timerEndsAt).getTime() <= Date.now()
    );

    for (const task of expiredTasks) {
      const notificationKey = `task-timer-notified:${task._id}:${task.timerEndsAt}`;
      if (localStorage.getItem(notificationKey)) continue;
      localStorage.setItem(notificationKey, 'true');
      if (Notification.permission !== 'granted') continue;
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        void navigator.serviceWorker.ready.then(registration => registration.showNotification('Temporizador agotado', {
          body: `La tarea "${task.name}" ha llegado a su límite.`,
          tag: notificationKey,
          icon: '/icons/icon-192.svg'
        }));
      } else {
        new Notification('Temporizador agotado', {
          body: `La tarea "${task.name}" ha llegado a su límite.`
        });
      }
    }
  }

  protected async updateTaskStatus(task: Task, status: Task['status']) {
    if (task.status === status) return;
    const user = this.currentUser();
    if (!user) return; // No debería ocurrir si la UI está bien guardada

    if (task.status === 'completada') {
      this.error.set('Las tareas completadas no se pueden modificar.');
      return;
    }

    // Si el usuario no es administrador:
    if (user.role !== 'admin') {
      if (!user.canEditTask) {
        this.error.set('No tienes permiso para cambiar el estado de la tarea.');
        return;
      }
      if (status === 'ejecutando' && !user.canSetExecuting) {
        this.error.set('No tienes permiso para cambiar la tarea a ejecución.');
        return;
      }
      if (status === 'completada' && !user.canSetCompleted) {
        this.error.set('No tienes permiso para completar la tarea.');
        return;
      }
    }

    try {
      const response = await apiFetch(`${API_BASE}/api/tasks/${task._id}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });

      if (!response.ok) {
        let errorMessage = 'No se pudo actualizar el estado de la tarea';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) { /* ignore if not JSON */ }
        throw new Error(errorMessage);
      }

      const updatedTask = await response.json();
      this.tasks.update(current =>
        current.map(t => t._id === updatedTask._id ? updatedTask : t)
      );

    } catch (err) {
      this.error.set(String(err));
    }
  }

  protected toggleTaskStatusMenu(taskId: string) {
    this.openTaskStatusMenuId.update(openTaskId => openTaskId === taskId ? null : taskId);
  }

  protected selectTaskStatus(task: Task, status: Task['status']) {
    this.openTaskStatusMenuId.set(null);
    void this.updateTaskStatus(task, status);
  }

  protected async deleteTask(taskToDelete: Task) {
    const user = this.currentUser();
    if (!user) return;

    if (user.role !== 'admin' && !user.canDelete) {
      this.error.set('No tienes permiso para eliminar tareas.');
      return;
    }

    if (!confirm(`¿Estás seguro de que quieres eliminar la tarea "${taskToDelete.name}"?`)) {
      return;
    }

    try {
    const response = await apiFetch(`${API_BASE}/api/tasks/${taskToDelete._id}`, { method: 'DELETE' });
      if (!response.ok) {
        let errorMessage = 'No se pudo eliminar la tarea';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) { /* ignore if not JSON */ }
        throw new Error(errorMessage);
      }

      if (user.role === 'admin') {
        const updatedTask = await response.json();
        this.tasks.update(current => current.map(t => (t._id === updatedTask._id ? updatedTask : t)));
      } else {
        this.tasks.update(current => current.filter(t => t._id !== taskToDelete._id));
      }
    } catch (err) {
      this.error.set(String(err));
    }
  }

  protected async restoreTask(taskToRestore: Task) {
    if (!confirm(`¿Estás seguro de que quieres restaurar la tarea "${taskToRestore.name}"?`)) {
      return;
    }

    try {
      const user = this.currentUser();
      if (!user || (user.role !== 'admin' && !user.canRestoreTask)) {
        return;
      }

      const response = await apiFetch(`${API_BASE}/api/tasks/${taskToRestore._id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}), // Enviamos un cuerpo JSON vacío para compatibilidad
      });

      if (!response.ok) {
        console.error('Restore task failed:', response.status, response.statusText); // Log de depuración
        let errorMessage = 'No se pudo restaurar la tarea';
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.message || errorMessage;
        } catch (jsonError) { /* ignore if not JSON */ }
        throw new Error(errorMessage);
      }

      const updatedTask = await response.json();
      this.tasks.update(current => current.map(t => (t._id === updatedTask._id ? updatedTask : t)));
    } catch (err) {
      this.error.set(String(err));
      console.error('Error in restoreTask:', err); // Log de depuración
    }
  }

  protected setFilterStatus(status: 'all' | Task['status'] | 'eliminadas') {
    this.currentFilterStatus.set(status);
    const url = status === 'all' ? '/tareas' : `/tareas/estado/${status}`;
    void this.router.navigateByUrl(url);
  }

  protected openPermissionsModal(user: User) {
    this.permissionsModalUser.set(user);
  }

  protected closePermissionsModal() {
    this.permissionsModalUser.set(null);
  }

  protected async toggleDeletePermission(user: User) {
    const canDelete = !user.canDelete;
    try {
      const response = await apiFetch(`${API_BASE}/api/users/${user._id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ canDelete })
      });

      if (!response.ok) {
        throw new Error('No se pudo actualizar el permiso');
      }

      const updatedUser = await response.json();
      // Update user in the main list
      this.users.update(current =>
        current.map(u => u._id === updatedUser._id ? updatedUser : u)
      );
      // Also update the user in the modal to reflect the change
      this.permissionsModalUser.set(updatedUser);

      // If the currently logged-in user is the one being edited, update their state too.
      if (this.currentUser()?._id === updatedUser._id) {
        this.currentUser.set(updatedUser);
      }
    } catch (err) {
      // Display error in the modal if possible, or globally
      this.error.set(String(err));
      // Close modal on error to avoid inconsistent state
      this.closePermissionsModal();
    }
  }

  protected async toggleProfileEditPermission(user: User) {
    const canEditProfile = !user.canEditProfile;
    try {
      const response = await apiFetch(`${API_BASE}/api/users/${user._id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ canEditProfile })
      });

      if (!response.ok) {
        throw new Error('No se pudo actualizar el permiso');
      }

      const updatedUser = await response.json();
      // Update user in the main list
      this.users.update(current =>
        current.map(u => u._id === updatedUser._id ? updatedUser : u)
      );
      // Also update the user in the modal to reflect the change
      this.permissionsModalUser.set(updatedUser);

      // If the currently logged-in user is the one being edited, update their state too.
      if (this.currentUser()?._id === updatedUser._id) {
        this.currentUser.set(updatedUser);
      }
    } catch (err) {
      this.error.set(String(err));
      this.closePermissionsModal();
    }
  }

  protected async toggleTaskEditPermission(user: User) {
    const canEditTask = !user.canEditTask;
    try {
      const response = await apiFetch(`${API_BASE}/api/users/${user._id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ canEditTask })
      });

      if (!response.ok) {
        throw new Error('No se pudo actualizar el permiso');
      }

      const updatedUser = await response.json();
      // Update user in the main list
      this.users.update(current =>
        current.map(u => u._id === updatedUser._id ? updatedUser : u)
      );
      // Also update the user in the modal to reflect the change
      this.permissionsModalUser.set(updatedUser);

      // If the currently logged-in user is the one being edited, update their state too.
      if (this.currentUser()?._id === updatedUser._id) {
        this.currentUser.set(updatedUser);
      }
    } catch (err) {
      this.error.set(String(err));
      this.closePermissionsModal();
    }
  }

  protected async toggleTaskPermission(user: User, permission: 'canSetExecuting' | 'canSetCompleted' | 'canRestoreTask') {
    const value = !user[permission];
    try {
      const response = await apiFetch(`${API_BASE}/api/users/${user._id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [permission]: value })
      });

      if (!response.ok) throw new Error('No se pudo actualizar el permiso');
      const updatedUser = await response.json();
      this.users.update(current => current.map(item => item._id === updatedUser._id ? updatedUser : item));
      this.permissionsModalUser.set(updatedUser);
      if (this.currentUser()?._id === updatedUser._id) this.currentUser.set(updatedUser);
    } catch (err) {
      this.error.set(String(err));
      this.closePermissionsModal();
    }
  }

  // --- Admin Login Modal Methods ---

  protected closeLoginModal() {
    this.loginModalUser.set(null);
    this.passwordInput.set('');
    this.loginError.set(null);
  }

  protected async attemptLogin() {
    const user = this.loginModalUser();
    if (!user) return;

    this.loginError.set(null);

    try {
      const response = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email, password: this.passwordInput() })
      });

      if (!response.ok) {
        let errorMessage = 'Clave incorrecta'; // Default error
        try {
          // The server might send a specific error message in JSON format
          const errorData = await response.json();
          errorMessage = errorData.message || errorMessage;
        } catch (jsonError) {
          // If the response isn't JSON, it's likely an HTML error page from the server.
          // We can log it for debugging but show a more generic message to the user.
          console.error('Server returned a non-JSON error response. This might be an HTML error page. Body:', await response.text().catch(() => 'Could not read error body.'));
          errorMessage = `Error del servidor (${response.status}). Verifique la consola del backend.`;
        }
        throw new Error(errorMessage);
      }

      const result: { token: string; user: User } = await response.json();
      const loggedInUser = result.user;

      // The `user` from `loginModalUser()` has the company info populated.
      // A non-admin user must have a company to log in. This can either be
      // pre-assigned to their profile or selected manually from the sidebar.
      if (user.role !== 'admin' && (!user.companies || user.companies.length === 0) && this.selectedEmpresa() === null) {
        this.loginError.set('Este usuario no tiene una empresa asignada. Por favor, seleccione una empresa para ingresar.');
        return; // Don't proceed
      }

      setAuthToken(result.token);
      this.realUser.set(loggedInUser);
      this._performLogin(loggedInUser);
      void this.loadUsers();
      this.closeLoginModal();
    } catch (err) {
      // Display the error in the modal, removing the "Error: " prefix.
      this.loginError.set(String(err).replace('Error: ', ''));
    }
  }
}
