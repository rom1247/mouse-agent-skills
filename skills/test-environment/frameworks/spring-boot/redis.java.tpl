// Managed by test-environment spring-redis-v1.
    private static final class LocalRedis {
        static final GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7-alpine")).withExposedPorts(6379);
        static { REDIS.start(); }
    }

    @DynamicPropertySource
    static void registerRedisProperties(DynamicPropertyRegistry registry) {
        String user = System.getenv("PIPELINE_REDIS_USER");
        String password = System.getenv("PIPELINE_REDIS_PASSWORD");
        String prefix = System.getenv("PIPELINE_REDIS_PREFIX");
        String mapped = System.getenv("PIPELINE_REDIS_PORT");
        if (user == null && password == null && prefix == null && mapped == null) {
            registry.add("spring.data.redis.host", LocalRedis.REDIS::getHost);
            registry.add("spring.data.redis.port", () -> LocalRedis.REDIS.getMappedPort(6379));
            registry.add("app.redis.key-prefix", () -> "test:");
            return;
        }
        if (user == null || !user.matches("p[a-f0-9]{24}") || !(user + ":").equals(prefix)
                || password == null || password.isEmpty() || mapped == null)
            throw new IllegalStateException("Invalid Redis lease");
        int port = Integer.parseInt(mapped);
        if (port < 1 || port > 65535) throw new IllegalStateException("Invalid Redis port");
        registry.add("spring.data.redis.host", () -> "127.0.0.1");
        registry.add("spring.data.redis.port", () -> port);
        registry.add("spring.data.redis.username", () -> user);
        registry.add("spring.data.redis.password", () -> password);
        registry.add("app.redis.key-prefix", () -> prefix);
    }
