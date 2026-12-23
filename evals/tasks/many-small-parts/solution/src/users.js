export function findUser(users, email) {
  const wanted = email.toLowerCase();
  return users.find((user) => user.email.toLowerCase() === wanted);
}
