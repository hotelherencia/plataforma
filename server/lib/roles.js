// Roles del panel de recepción y las secciones (pestañas) que puede abrir cada uno.
// El rol depende de la contraseña con que se ingresa: ADMIN_PASSWORD o RECEPCION_PASSWORD.

export const ROLES = {
  admin: { label: 'Administrador', sections: ['bienvenida', 'mapa', 'reservas', 'novedades', 'habitaciones'] },
  recepcion: { label: 'Recepcionista', sections: ['bienvenida', 'mapa', 'reservas', 'novedades'] },
};

/** ¿El rol puede abrir la sección? Un rol desconocido no puede abrir ninguna. */
export const canAccess = (role, section) => Boolean(Object.hasOwn(ROLES, String(role)) && ROLES[role].sections.includes(section));
