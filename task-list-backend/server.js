const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const Task = require('./models/task');
const Role = require('./models/role');
const User = require('./models/user');
const Empresa = require('./models/empresa');
const Notification = require('./models/notification');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const crypto = require('crypto');
const webpush = require('web-push');
const nodemailer = require('nodemailer');
const { createAccessToken, createAuthMiddleware, registerPresenceRoutes, requireAdmin } = require('./auth');

const app = express();

app.use(cors());
app.use(express.json());

const MONGO_URI = process.env.MONGO_URI;
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('JWT_SECRET es obligatorio y debe tener al menos 32 caracteres.');
  process.exit(1);
}

if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT) {
  webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
} else {
  console.warn('Web Push deshabilitado: faltan variables VAPID.');
}

if (process.env.ADMIN_NOTIFICATION_EMAILS && !process.env.SMTP_HOST) {
  console.warn(`Correo de nuevas tareas configurado para ${process.env.ADMIN_NOTIFICATION_EMAILS}, pero SMTP está deshabilitado.`);
}

function createSmtpTransporter() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASSWORD.replace(/\s/g, '')
    }
  });
}

const smtpTransporter = createSmtpTransporter();
if (!smtpTransporter) {
  console.warn('SMTP deshabilitado: faltan SMTP_HOST, SMTP_USER o SMTP_PASSWORD.');
} else {
  smtpTransporter.verify()
    .then(() => console.log('SMTP listo para enviar correos.'))
    .catch(error => console.error(`SMTP no pudo autenticarse (${error.code || 'UNKNOWN'}): ${error.message}`));
}

if (!MONGO_URI) {
  console.error('Falta la variable de entorno MONGO_URI. Configúrala en task-list-backend/.env.');
  process.exit(1);
}

// Helper functions for password hashing
function generateSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
}

app.use('/api', createAuthMiddleware(User, JWT_SECRET));

async function seedRoles() {
  try {
    const roles = [
      { name: 'admin', permissions: { canDelete: true, canEditProfile: true, canEditTask: true, canSetExecuting: true, canSetCompleted: true, canRestoreTask: true } },
      { name: 'editor', permissions: { canDelete: false, canEditProfile: true, canEditTask: true, canSetExecuting: true, canSetCompleted: false, canRestoreTask: false } },
      { name: 'viewer', permissions: { canDelete: false, canEditProfile: false, canEditTask: false, canSetExecuting: false, canSetCompleted: false, canRestoreTask: false } }
    ];

    for (const roleData of roles) {
      // Crea el rol si no existe, o lo actualiza si los permisos han cambiado en el código.
      await Role.updateOne({ name: roleData.name }, { $set: roleData }, { upsert: true });
    }
    //console.log('Roles inicializados/verificados con éxito.');
  } catch (error) {
    console.error('Error al inicializar los roles:', error);
  }
}

// --- RUTAS DE LA API ---

app.get('/api/health', (req, res) => {
  const databaseConnected = mongoose.connection.readyState === 1;
  res.json({
    status: databaseConnected ? 'ok' : 'degraded',
    databaseConnected,
    smtpConfigured: Boolean(smtpTransporter),
    notificationRecipientsConfigured: Boolean(process.env.ADMIN_NOTIFICATION_EMAILS)
  });
});

app.get('/api/push/public-key', (req, res) => {
  if (!process.env.VAPID_PUBLIC_KEY) {
    return res.status(503).json({ message: 'Las notificaciones push no están configuradas.' });
  }
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
});

app.post('/api/push/subscribe', async (req, res) => {
  try {
    const userId = req.authUser._id;
    const subscription = req.body;
    if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
      return res.status(400).json({ message: 'Suscripción push inválida' });
    }

    await User.findByIdAndUpdate(userId, { $pull: { pushSubscriptions: { endpoint: subscription.endpoint } } });
    await User.findByIdAndUpdate(userId, { $push: { pushSubscriptions: subscription } });
    res.status(201).json({ message: 'Suscripción push registrada' });
  } catch (error) {
    console.error('Error al registrar la suscripción push:', error);
    res.status(500).json({ message: 'No se pudo registrar la suscripción push' });
  }
});

async function notifyAdminsAboutNewTask(task) {
  const admins = await User.find({ role: 'admin' }).select('_id name email pushSubscriptions');
  const title = 'Nueva tarea creada';
  const creatorName = task?.userId?.name || 'Un usuario';
  const message = `${creatorName} creó la tarea "${task.name}".`;
  try {
    await Notification.insertMany(admins.map(admin => ({ userId: admin._id, title, message })));
  } catch (error) {
    console.error('Error al guardar notificaciones internas:', error.message);
  }

  const configuredEmails = (process.env.ADMIN_NOTIFICATION_EMAILS || '')
    .split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
  const recipients = [...new Set([
    ...admins.map(admin => admin.email),
    ...configuredEmails
  ].filter(email => typeof email === 'string' && email.trim()))];
  if (smtpTransporter && recipients.length > 0) {
    try {
      await smtpTransporter.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: recipients, subject: title, text: message });
      console.log(`Correo de nueva tarea enviado a: ${recipients.join(', ')}`);
    } catch (error) {
      console.error('Error al enviar correo de nueva tarea:', error.message);
    }
  }

  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY || !process.env.VAPID_SUBJECT) return;
  const payload = JSON.stringify({
    notification: {
      title,
      body: message,
      icon: '/icons/icon-192.svg',
      data: { url: '/' }
    }
  });

  await Promise.all(admins.flatMap(admin => admin.pushSubscriptions.map(async subscription => {
    try {
      await webpush.sendNotification(subscription, payload);
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        await User.updateOne({ _id: admin._id }, { $pull: { pushSubscriptions: { endpoint: subscription.endpoint } } });
      } else {
        console.error('Error al enviar notificación push:', error.message);
      }
    }
  })));
}

app.get('/api/notifications', async (req, res) => {
  try {
    const userId = req.authUser._id;
    await Notification.deleteMany({
      userId,
      read: true,
      $or: [
        { readAt: { $lte: new Date(Date.now() - 15 * 60 * 1000) } },
        { readAt: null, createdAt: { $lte: new Date(Date.now() - 15 * 60 * 1000) } }
      ]
    });
    res.json(await Notification.find({ userId }).sort({ createdAt: -1 }).limit(30));
  } catch (error) {
    res.status(500).json({ message: 'No se pudieron cargar las notificaciones' });
  }
});

app.put('/api/notifications/:id/read', async (req, res) => {
  try {
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.id, userId: req.authUser._id },
      { read: true, readAt: new Date() },
      { returnDocument: 'after' }
    );
    if (!notification) return res.status(404).json({ message: 'Notificación no encontrada' });
    res.json(notification);
  } catch (error) {
    res.status(500).json({ message: 'No se pudo marcar la notificación' });
  }
});

// Vista pública de tareas activas para compartirlas con otros usuarios.
app.get('/api/tasks/public/:userId', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
      return res.status(400).json({ message: 'ID de usuario inválido' });
    }

    const user = await User.findById(req.params.userId).select('name');
    if (!user) {
      return res.status(404).json({ message: 'Usuario no encontrado' });
    }

    const tasks = await Task.find({
      userId: req.params.userId,
      isDeleted: { $ne: true }
    })
      .populate('userId', 'name')
      .sort({ createdAt: -1 });

    res.json({ userName: user.name, tasks });
  } catch (error) {
    console.error('Error al obtener las tareas públicas:', error);
    res.status(500).json({ message: 'Error al obtener las tareas públicas' });
  }
});

// 1. Obtener solo tareas activas (que no hayan sido anuladas/eliminadas)
app.get('/api/tasks', async (req, res) => {
  try {
    const userId = req.authUser._id;
    const userRole = req.authUser.role;

    // Si el rol es admin, no filtramos por usuario para obtener todas las tareas.
    const baseFilter = userRole === 'admin' ? {} : { userId: userId };
    const deletedFilter = req.query.includeDeleted === 'true' ? {} : { isDeleted: { $ne: true } };
    const tasks = await Task.find({ ...baseFilter, ...deletedFilter })
      .populate('userId', 'name') // Añadimos el nombre del usuario a cada tarea
      .sort({ createdAt: -1 });
    res.json(tasks);
  } catch (error) {
    console.error('Error al obtener las tareas:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al obtener las tareas', ...errorMessage });
  }
});

// 2. Crear nueva tarea
app.post('/api/tasks', async (req, res) => {
  try {
    const requestorId = req.authUser._id;
    const requestorRole = req.authUser.role;

    const { name, status, userId: assignedUserId, timerMinutes } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ message: 'El nombre de la tarea es obligatorio' });
    }
    if (status && !['completada', 'ejecutando', 'acumulada'].includes(status)) {
      return res.status(400).json({ message: 'Estado no válido' });
    }
    if (timerMinutes !== undefined && requestorRole !== 'admin') {
      return res.status(403).json({ message: 'Solo un administrador puede configurar el temporizador.' });
    }
    if (timerMinutes !== undefined && timerMinutes !== null && (!Number.isInteger(timerMinutes) || timerMinutes < 1 || timerMinutes > 10080)) {
      return res.status(400).json({ message: 'El temporizador debe estar entre 1 y 10080 minutos.' });
    }

    let taskOwnerId = requestorId;
    // Only an admin can create a task for another user.
    if (requestorRole === 'admin' && assignedUserId) {
      taskOwnerId = assignedUserId;
    }

    const taskData = {
      name: name.trim(),
      userId: taskOwnerId,
      status: status || 'ejecutando',
      timerMinutes: requestorRole === 'admin' ? timerMinutes ?? null : null,
      timerEndsAt: requestorRole === 'admin' && timerMinutes ? new Date(Date.now() + timerMinutes * 60 * 1000) : null
    };

    const task = new Task(taskData);
    const savedTask = await task.save();
    const populatedTask = await Task.findById(savedTask._id).populate('userId', 'name');
    void notifyAdminsAboutNewTask(populatedTask).catch(error => {
      console.error('Error al notificar la nueva tarea:', error.message);
    });
    res.status(201).json(populatedTask);
  } catch (error) {
    console.error('Error al crear la tarea:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al crear la tarea', ...errorMessage });
  }
});

// 3. Actualizar estado o realizar eliminación lógica (eliminado)
app.put('/api/tasks/:id/status', async (req, res) => {
  try {
    const user = req.authUser;
    const userRole = user.role;
    const { status } = req.body;

    const task = await Task.findById(req.params.id);
    if (!task) {
      return res.status(404).json({ message: 'Tarea no encontrada' });
    }

    if (userRole !== 'admin' && task.userId.toString() !== user._id.toString()) {
      return res.status(403).json({ message: 'No tiene permiso para modificar esta tarea.' });
    }

    if (userRole !== 'admin') {
      if (!user.canEditTask) {
        return res.status(403).json({ message: 'No tiene permiso para editar el estado de la tarea.' });
      }
    }

    if (task.status === 'completada' && userRole !== 'admin') {
      return res.status(403).json({ message: 'Las tareas completadas no se pueden modificar.' });
    }

    if (userRole !== 'admin' && status === 'ejecutando' && !user.canSetExecuting) {
      return res.status(403).json({ message: 'No tiene permiso para cambiar la tarea a ejecución.' });
    }
    if (userRole !== 'admin' && status === 'completada' && !user.canSetCompleted) {
      return res.status(403).json({ message: 'No tiene permiso para completar la tarea.' });
    }

    if (!['completada', 'ejecutando', 'acumulada'].includes(status)) {
      return res.status(400).json({ message: 'Estado no válido' });
    }

    const isCompleted = status === 'completada';

    const updateData = {
      status: status,
      completed: isCompleted,
      completedAt: isCompleted ? new Date() : null,
    };

    const updatedTask = await Task.findByIdAndUpdate(
      req.params.id,
      updateData,
      { returnDocument: 'after', runValidators: true }
    ).populate('userId', 'name');

    if (!updatedTask) {
      return res.status(404).json({ message: 'Tarea no encontrada' });
    }

    res.json(updatedTask);
  } catch (error) {
    console.error('Error al actualizar la tarea:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al actualizar la tarea', ...errorMessage });
  }
});

// 3.5. Actualizar tarea (nombre o estado)
app.put('/api/tasks/:id', async (req, res) => {
  try {
    const user = req.authUser;
    const userRole = user.role;
    const { name, status, userId: assignedUserId, timerMinutes } = req.body;

    // Only admins or users with canEditTask permission can edit tasks
    if (userRole !== 'admin' && !user.canEditTask) {
      return res.status(403).json({ message: 'No tiene permiso para editar tareas.' });
    }

    const task = await Task.findById(req.params.id);
    if (!task) {
      return res.status(404).json({ message: 'Tarea no encontrada' });
    }

    if (userRole !== 'admin' && task.userId.toString() !== user._id.toString()) {
      return res.status(403).json({ message: 'No tiene permiso para modificar esta tarea.' });
    }

    if (task.status === 'completada' && userRole !== 'admin') {
      return res.status(403).json({ message: 'Las tareas completadas no se pueden editar.' });
    }

    if (name !== undefined && (!name || !name.trim())) {
      return res.status(400).json({ message: 'El nombre de la tarea es obligatorio' });
    }
    if (status !== undefined && !['completada', 'ejecutando', 'acumulada'].includes(status)) {
      return res.status(400).json({ message: 'Estado no válido' });
    }
    if (timerMinutes !== undefined && userRole !== 'admin') {
      return res.status(403).json({ message: 'Solo un administrador puede configurar el temporizador.' });
    }
    if (timerMinutes !== undefined && timerMinutes !== null && (!Number.isInteger(timerMinutes) || timerMinutes < 1 || timerMinutes > 10080)) {
      return res.status(400).json({ message: 'El temporizador debe estar entre 1 y 10080 minutos.' });
    }

    const updateData = {};
    if (name !== undefined) updateData.name = name.trim();
    if (status !== undefined) updateData.status = status;
    if (userRole === 'admin' && assignedUserId) {
      updateData.userId = assignedUserId;
    }
    if (userRole === 'admin' && timerMinutes !== undefined) {
      updateData.timerMinutes = timerMinutes;
      updateData.timerEndsAt = timerMinutes ? new Date(Date.now() + timerMinutes * 60 * 1000) : null;
    }

    const updatedTask = await Task.findByIdAndUpdate(
      req.params.id,
      updateData,
      { returnDocument: 'after', runValidators: true }
    ).populate('userId', 'name');

    if (!updatedTask) {
      return res.status(404).json({ message: 'Tarea no encontrada' });
    }

    res.json(updatedTask);
  } catch (error) {
    console.error('Error al actualizar la tarea:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al actualizar la tarea', ...errorMessage });
  }
});

// 4. Eliminar lógicamente una tarea completada
app.delete('/api/tasks/:id', async (req, res) => {
  try {
    const user = req.authUser;
    const userRole = user.role;
    const existingTask = await Task.findById(req.params.id);
    if (!existingTask) {
      return res.status(404).json({ message: 'Tarea no encontrada' });
    }

    if (userRole !== 'admin' && existingTask.userId.toString() !== user._id.toString()) {
      return res.status(403).json({ message: 'No tiene permiso para eliminar esta tarea.' });
    }

    if (existingTask.isDeleted) {
      return res.status(403).json({ message: 'La tarea ya fue eliminada' });
    }

    // Only admins or users with the specific permission can delete tasks.
    if (userRole !== 'admin' && !user.canDelete) {
      return res.status(403).json({ message: 'No tiene permiso para eliminar esta tarea.' });
    }

    const updatedTask = await Task.findByIdAndUpdate(
      req.params.id,
      { isDeleted: true },
      { returnDocument: 'after', runValidators: true }
    ).populate('userId', 'name');

    res.json(updatedTask);
  } catch (error) {
    console.error('Error al eliminar la tarea:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al eliminar la tarea', ...errorMessage });
  }
});

// 4.5. Restaurar una tarea eliminada (solo admin)
app.post('/api/tasks/:id/restore', async (req, res) => {
  try {
    const user = req.authUser;
    const userRole = user.role;
    if (userRole !== 'admin' && !user.canRestoreTask) {
      return res.status(403).json({ message: 'No tiene permiso para restaurar tareas.' });
    }

    // Validar que el ID sea un ObjectId válido de Mongoose
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'ID de tarea inválido.' });
    }

    if (userRole !== 'admin') {
      const task = await Task.findById(req.params.id).select('userId');
      if (!task || task.userId.toString() !== user._id.toString()) {
        return res.status(403).json({ message: 'No tiene permiso para restaurar esta tarea.' });
      }
    }

    const updatedTask = await Task.findByIdAndUpdate(
      req.params.id,
      {
        isDeleted: false,
        status: 'ejecutando',
        completed: false,
        completedAt: null
      },
      { returnDocument: 'after', runValidators: true }
    ).populate('userId', 'name');

    if (!updatedTask) {
      return res.status(404).json({ message: 'Tarea no encontrada' });
    }

    res.json(updatedTask);
  } catch (error) {
    console.error('Error al restaurar la tarea:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al restaurar la tarea', ...errorMessage });
  }
});

// 5. Obtener usuarios
app.get('/api/users', async (req, res) => {
  try {
    const users = await User.find()
      .select('-password -salt -pushSubscriptions')
      .populate('companies', 'name')
      .sort({ createdAt: -1 });
    res.json(users);
  } catch (error) {
    console.error('Error al obtener los usuarios:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al obtener los usuarios', ...errorMessage });
  }
});

// 6. Crear usuario
app.post('/api/users', requireAdmin, async (req, res) => {
  try {
    const { name, email, role, password, companyIds } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ message: 'El nombre es obligatorio' });
    }

    if (!email || !email.trim()) {
      return res.status(400).json({ message: 'El correo es obligatorio' });
    }

    if (!password || !password.trim()) {
      return res.status(400).json({ message: 'La clave es obligatoria' });
    }

    const roleDoc = await Role.findOne({ name: role || 'viewer' });
    if (!roleDoc) {
      return res.status(400).json({ message: `El rol '${role}' no es válido.` });
    }

    const salt = generateSalt();
    const hashedPassword = hashPassword(password, salt);

    const user = new User({
      name: name.trim(),
      email: email.trim(),
      role: role || 'viewer',
      password: hashedPassword,
      salt: salt,
      // Se asegura que no haya IDs de empresa duplicados para el mismo usuario.
      companies: [...new Set(companyIds || [])],
      ...roleDoc.permissions.toObject() // Asigna los permisos por defecto del rol
    });

    const createdUser = await user.save();
    const populatedUser = await User.findById(createdUser._id)
      .populate('companies', 'name')
      .select('-password -salt -pushSubscriptions');

    res.status(201).json(populatedUser);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: `El correo '${req.body.email}' ya existe.` });
    }
    console.error('Error al crear el usuario:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al crear el usuario', ...errorMessage });
  }
});

// 7. Actualizar usuario
app.put('/api/users/:id', async (req, res) => {
  try {
    const { name, email, role, password, companyIds, canDelete, canEditProfile, canEditTask, canSetExecuting, canSetCompleted, canRestoreTask } = req.body;
    const updateData = {};

    const userId = req.params.id;
    const currentUser = await User.findById(userId);

    if (!currentUser) {
      return res.status(404).json({ message: 'Usuario no encontrado' });
    }

    const requestor = req.authUser;
    const requestorId = requestor._id.toString();
    const requestorRole = requestor.role;
    const permissionFields = { canDelete, canEditProfile, canEditTask, canSetExecuting, canSetCompleted, canRestoreTask };
    const isAdmin = requestorRole === 'admin';
    const isSelf = requestorId === req.params.id;
    if (!isAdmin && !isSelf) {
      return res.status(403).json({ message: 'Solo puede editar su propio perfil.' });
    }
    if (!isAdmin && Object.values(permissionFields).some(value => value !== undefined)) {
      return res.status(403).json({ message: 'Solo los administradores pueden administrar permisos.' });
    }
    if (!isAdmin && role !== undefined && role !== currentUser.role) {
      return res.status(403).json({ message: 'Solo los administradores pueden cambiar roles.' });
    }
    if (!isAdmin && companyIds !== undefined
      && (!Array.isArray(companyIds)
        || JSON.stringify([...companyIds].sort()) !== JSON.stringify(currentUser.companies.map(company => company.toString()).sort()))) {
      return res.status(403).json({ message: 'Solo los administradores pueden cambiar las empresas asignadas.' });
    }
    if (!isAdmin && !currentUser.canEditProfile) {
      return res.status(403).json({ message: 'No tiene permiso para editar su perfil.' });
    }

    // Explicitly build the update object to control which fields can be updated
    if (name !== undefined) updateData.name = name.trim();
    if (email !== undefined) updateData.email = email.trim();

    // Handle role change and associated permissions
    if (role !== undefined && isAdmin) {
      // If the role is actually changing
      if (currentUser.role !== role) {
        // Validation: Prevent changing an admin's role if it would leave 2 or fewer admins
        if (currentUser.role === 'admin' && role !== 'admin') {
          const adminCount = await User.countDocuments({ role: 'admin' });
          if (adminCount <= 2) { // If there are 2 or fewer admins, prevent demotion
            return res.status(403).json({ message: 'No se puede cambiar el rol de administrador si quedan 2 o menos administradores.' });
          }
        }
        // Fetch permissions for the new role
        const roleDoc = await Role.findOne({ name: role });
        if (!roleDoc) {
          return res.status(400).json({ message: `El rol '${role}' no es válido.` });
        }
        updateData.role = role;
        // Apply default permissions from the new role
        Object.assign(updateData, roleDoc.permissions.toObject());
      } else {
        // Role is not changing, but we still include it in updateData for consistency
        updateData.role = role;
      }
    }

    // Individual permission overrides (if provided, they take precedence over role defaults)
    if (canDelete !== undefined) updateData.canDelete = canDelete;
    if (canEditProfile !== undefined) updateData.canEditProfile = canEditProfile;
    if (canEditTask !== undefined) updateData.canEditTask = canEditTask;
    if (canSetExecuting !== undefined) updateData.canSetExecuting = canSetExecuting;
    if (canSetCompleted !== undefined) updateData.canSetCompleted = canSetCompleted;
    if (canRestoreTask !== undefined) updateData.canRestoreTask = canRestoreTask;

    // If a new password is provided, hash it.
    if (password && password.trim() !== '') {
      updateData.salt = generateSalt();
      updateData.password = hashPassword(password, updateData.salt);
    }
    if (isAdmin && req.body.hasOwnProperty('companyIds')) {
      // Se asegura que no haya IDs de empresa duplicados para el mismo usuario.
      const companyIds = req.body.companyIds || [];
      updateData.companies = [...new Set(companyIds)];
    }

    // Ensure updateData is not empty before attempting to update
    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ message: 'No se proporcionaron datos para actualizar.' });
    }

    const updatedUser = await User.findByIdAndUpdate(req.params.id, updateData, {
      returnDocument: 'after',
      runValidators: true
    })
      .populate('companies', 'name')
      .select('-password -salt -pushSubscriptions');

    if (!updatedUser) {
      return res.status(404).json({ message: 'Usuario no encontrado' });
    }

    res.json(updatedUser);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: `El correo '${req.body.email}' ya existe.` });
    }
    console.error('Error al actualizar el usuario:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al actualizar el usuario', ...errorMessage });
  }
});

// 8. Eliminar usuario
app.delete('/api/users/:id', requireAdmin, async (req, res) => {
  try {
    const userToDelete = await User.findById(req.params.id);
    if (!userToDelete) {
      return res.status(404).json({ message: 'Usuario no encontrado' });
    }

    // Validation: Prevent deleting an admin if it would leave 3 or fewer admins
    if (userToDelete.role === 'admin') {
      const adminCount = await User.countDocuments({ role: 'admin' });
      if (adminCount <= 3) {
        return res.status(403).json({ message: 'No se puede eliminar el administrador. Debe haber más de 3 administradores.' });
      }
    }

    await userToDelete.deleteOne();

    res.json({ message: 'Usuario eliminado correctamente' });
  } catch (error) {
    console.error('Error al eliminar el usuario:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al eliminar el usuario', ...errorMessage });
  }
});

// --- AUTH ROUTES ---

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email y clave son requeridos' });
    }

    // Find user by email but don't exclude password from this specific query
    const user = await User.findOne({ email }).select('+password +salt');

    if (!user || !user.salt) {
      return res.status(401).json({ message: 'Usuario o clave incorrecta' });
    }

    const hashedPassword = hashPassword(password, user.salt);

    if (user.password !== hashedPassword) {
      return res.status(401).json({ message: 'Usuario o clave incorrecta' });
    }

    user.lastActiveAt = new Date();
    user.isOnline = true;
    await user.save();

    // Now that user is authenticated, populate and remove sensitive fields
    await user.populate({ path: 'companies', select: 'name' });
    const userObject = user.toObject();
    delete userObject.password;
    delete userObject.salt;
    delete userObject.pushSubscriptions;

    const token = createAccessToken(user._id.toString(), JWT_SECRET, JWT_EXPIRES_IN);
    res.json({ token, user: userObject });
  } catch (error) {
    console.error('Error during login:', error);
    res.status(500).json({ message: 'Error en el servidor durante el inicio de sesión' });
  }
});

registerPresenceRoutes(app);

app.get('/api/auth/me', (req, res) => {
  res.json(req.authUser);
});

// --- RUTAS DE EMPRESAS ---

// Obtener empresas
app.get('/api/empresas', async (req, res) => {
  try {
    // 1. Fetch all companies and convert to plain objects
    const empresas = await Empresa.find().sort({ createdAt: -1 }).lean();

    // 2. Fetch all users that have at least one company assigned
    const usersWithCompanies = await User.find({ 'companies.0': { $exists: true } })
      .select('name companies')
      .lean();

    // 3. Create a map of companyId -> user.name
    const companyToUserMap = new Map();
    for (const user of usersWithCompanies) {
      for (const companyId of user.companies) {
        companyToUserMap.set(companyId.toString(), user.name);
      }
    }

    // 4. Augment companies with user information
    const augmentedEmpresas = empresas.map(empresa => ({
      ...empresa,
      assignedUser: companyToUserMap.get(empresa._id.toString()) || null,
    }));

    res.json(augmentedEmpresas);
  } catch (error) {
    console.error('Error al obtener las empresas:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al obtener las empresas', ...errorMessage });
  }
});

// Crear empresa
app.post('/api/empresas', requireAdmin, async (req, res) => {
  try {
    const { name, rubro } = req.body;
    if (!name || !name.trim() || !rubro || !rubro.trim()) {
      return res.status(400).json({ message: 'Nombre y Rubro son obligatorios' });
    }
    const empresa = new Empresa({ name: name.trim(), rubro: rubro.trim() });
    const createdEmpresa = await empresa.save();

    // Convertir a objeto plano y añadir 'assignedUser' para consistencia con GET /api/empresas
    const empresaObject = createdEmpresa.toObject();
    empresaObject.assignedUser = null;

    res.status(201).json(empresaObject);
  } catch (error) {
    console.error('Error al crear la empresa:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al crear la empresa', ...errorMessage });
  }
});

// Actualizar empresa
app.put('/api/empresas/:id', requireAdmin, async (req, res) => {
  try {
    const { name, rubro } = req.body;
    if (!name || !name.trim() || !rubro || !rubro.trim()) {
      return res.status(400).json({ message: 'Nombre y Rubro son obligatorios' });
    }
    const updateData = { name: name.trim(), rubro: rubro.trim() };

    const updatedEmpresa = await Empresa.findByIdAndUpdate(
      req.params.id,
      updateData,
      { returnDocument: 'after', runValidators: true }
    );
    if (!updatedEmpresa) {
      return res.status(404).json({ message: 'Empresa no encontrada' });
    }

    // Buscar el usuario asignado para devolver un objeto consistente
    const assignedUser = await User.findOne({ companies: updatedEmpresa._id }).select('name').lean();
    const empresaObject = updatedEmpresa.toObject();
    empresaObject.assignedUser = assignedUser ? assignedUser.name : null;

    res.json(empresaObject);
  } catch (error) {
    console.error('Error al actualizar la empresa:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al actualizar la empresa', ...errorMessage });
  }
});

// Eliminar empresa
app.delete('/api/empresas/:id', requireAdmin, async (req, res) => {
  try {
    const deletedEmpresa = await Empresa.findByIdAndDelete(req.params.id);
    if (!deletedEmpresa) {
      return res.status(404).json({ message: 'Empresa no encontrada' });
    }
    res.json({ message: 'Empresa eliminada correctamente' });
  } catch (error) {
    console.error('Error al eliminar la empresa:', error);
    const errorMessage = process.env.NODE_ENV === 'production' ? {} : { error: error.message };
    res.status(500).json({ message: 'Error al eliminar la empresa', ...errorMessage });
  }
});

async function startServer() {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    console.log('¡Conectado a MongoDB con éxito!');
    await seedRoles();

    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => {
      console.log(`Servidor ejecutándose en el puerto ${PORT}`);
    });
  } catch (error) {
    console.error(`Error al conectar a MongoDB: ${error.message}`);
    process.exitCode = 1;
  }
}

void startServer();