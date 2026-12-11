/**
 * Testes de integração rodam SÓ num banco descartável, indicado em TEST_DATABASE_URL.
 * Trava: o nome do banco precisa terminar em "_test" — nunca roda no banco de desenvolvimento
 * nem no de produção, mesmo que alguém aponte a variável errada.
 */
const url = process.env.TEST_DATABASE_URL;
if (url) {
  const dbName = url.split("?")[0].split("/").pop() || "";
  if (!dbName.endsWith("_test")) {
    throw new Error(`TEST_DATABASE_URL precisa apontar para um banco *_test (recebido: "${dbName}")`);
  }
  process.env.DATABASE_URL = url;
} else {
  // Sem banco de teste: os testes de integração são pulados (os de lógica pura rodam)
  process.env.DATABASE_URL = "mysql://invalid:invalid@127.0.0.1:1/unset_test";
}
export const HAS_TEST_DB = !!url;
