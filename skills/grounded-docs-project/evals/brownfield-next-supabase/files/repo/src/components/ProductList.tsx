"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { createClient } from "@/lib/supabase/client";

const Filter = z.object({ search: z.string().optional() });

export function ProductList() {
  const supabase = createClient();
  const form = useForm({ resolver: zodResolver(Filter) });
  const search = form.watch("search");
  const products = useQuery({
    queryKey: ["products", search],
    queryFn: async () => {
      const { data } = await supabase
        .from("products")
        .select("*")
        .ilike("name", `%${search ?? ""}%`);
      return data ?? [];
    },
  });
  return (
    <ul className={clsx("grid gap-4", products.isLoading && "opacity-50")}>
      {products.data?.map((p) => (
        <li key={p.id}>{p.name}</li>
      ))}
    </ul>
  );
}
