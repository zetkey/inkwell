export interface DbmlTemplate {
  id: string;
  name: string;
  description: string;
  source: string;
}

const BLOG = `Table users {
  id integer [pk, increment]
  email varchar [unique, not null]
  name varchar
  created_at timestamp
}

Table posts {
  id integer [pk, increment]
  author_id integer [not null]
  title varchar [not null]
  body text
  published_at timestamp
}

Table comments {
  id integer [pk, increment]
  post_id integer [not null]
  author_id integer [not null]
  body text [not null]
  created_at timestamp
}

Ref: posts.author_id > users.id
Ref: comments.post_id > posts.id
Ref: comments.author_id > users.id
`;

const ECOMMERCE = `Table customers {
  id integer [pk, increment]
  email varchar [unique, not null]
  full_name varchar
  created_at timestamp
}

Table products {
  id integer [pk, increment]
  name varchar [not null]
  sku varchar [unique]
  price decimal [not null]
  stock integer [not null, default: 0]
}

Table orders {
  id integer [pk, increment]
  customer_id integer [not null]
  status varchar [not null, default: 'pending']
  total decimal
  ordered_at timestamp
}

Table order_items {
  id integer [pk, increment]
  order_id integer [not null]
  product_id integer [not null]
  quantity integer [not null, default: 1]
  unit_price decimal [not null]
}

Ref: orders.customer_id > customers.id
Ref: order_items.order_id > orders.id
Ref: order_items.product_id > products.id
`;

const AUTH = `Table users {
  id integer [pk, increment]
  email varchar [unique, not null]
  password_hash varchar [not null]
  created_at timestamp
}

Table roles {
  id integer [pk, increment]
  name varchar [unique, not null]
}

Table user_roles {
  user_id integer [not null]
  role_id integer [not null]
}

Table sessions {
  id uuid [pk]
  user_id integer [not null]
  expires_at timestamp [not null]
}

Ref: user_roles.user_id > users.id
Ref: user_roles.role_id > roles.id
Ref: sessions.user_id > users.id
`;

export const DBML_TEMPLATES: DbmlTemplate[] = [
  {
    id: "blog",
    name: "Blog",
    description: "Users, posts and comments",
    source: BLOG,
  },
  {
    id: "ecommerce",
    name: "E-commerce",
    description: "Customers, products, orders and order items",
    source: ECOMMERCE,
  },
  {
    id: "auth",
    name: "Auth & roles",
    description: "Users, roles, sessions and role assignments",
    source: AUTH,
  },
];
