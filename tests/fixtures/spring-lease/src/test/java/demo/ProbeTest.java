package demo;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.junit.jupiter.api.Assertions.*;

class ProbeTest extends Base {
    @Configuration
    @EnableAutoConfiguration
    static class Config {}

    @Autowired StringRedisTemplate redis;
    @Autowired JdbcTemplate sql;
    @Value("${app.redis.key-prefix}") String prefix;

    @Test
    void isolated() {
        String db = System.getenv("PIPELINE_DB_NAME");
        if (db != null) {
            assertEquals(db, sql.queryForObject("select database()", String.class));
            assertEquals(db + ":", prefix);
            assertThrows(org.springframework.dao.DataAccessException.class,
                    () -> redis.opsForValue().set("other:key", "x"));
        } else {
            assertEquals("test:", prefix);
        }
        sql.execute("create table isolated(id int)");
        assertNull(redis.opsForValue().get(prefix + "key"));
        redis.opsForValue().set(prefix + "key", "ok");
        assertEquals("ok", redis.opsForValue().get(prefix + "key"));
    }
}
