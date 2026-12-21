// Managed by test-environment spring-mysql-v1. Ordinary Maven keeps Testcontainers.
    private static final class Local {
        static final MySQLContainer<?> MYSQL = new MySQLContainer<>(DockerImageName.parse("mysql:8"));
        static { MYSQL.start(); }
    }

    private static String required(String key) {
        String value = System.getenv(key);
        if (value == null || value.trim().isEmpty()) throw new IllegalStateException("Incomplete test lease");
        return value;
    }

    @DynamicPropertySource
    static void registerDataSourceProperties(DynamicPropertyRegistry registry) {
        String database = System.getenv("PIPELINE_DB_NAME");
        if (database == null) {
            if (System.getenv("PIPELINE_DB_PORT") != null || System.getenv("PIPELINE_DB_PASSWORD") != null)
                throw new IllegalStateException("Incomplete test lease");
            registry.add("spring.datasource.url", Local.MYSQL::getJdbcUrl);
            registry.add("spring.datasource.username", Local.MYSQL::getUsername);
            registry.add("spring.datasource.password", Local.MYSQL::getPassword);
            return;
        }
        int port = Integer.parseInt(required("PIPELINE_DB_PORT"));
        if (!database.matches("p[a-f0-9]{24}") || port < 1 || port > 65535)
            throw new IllegalStateException("Invalid test lease");
        String password = required("PIPELINE_DB_PASSWORD");
        registry.add("spring.datasource.url", () -> "jdbc:mysql://127.0.0.1:" + port + "/" + database
                + "?allowPublicKeyRetrieval=true&useSSL=false");
        registry.add("spring.datasource.username", () -> database);
        registry.add("spring.datasource.password", () -> password);
    }
